"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { PlumbingReportBuilder,type ReportPhotoChoice } from "@/components/jobs/plumbing-report-builder";
import type { PlumbingReportDraft } from "@/lib/platform/reports/plumbing/types";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { EmailHtmlPreview } from "@/components/jobs/email-preview";
import { ActionHint } from "@/components/jobs/action-hint";
import { choiceButtonClass } from "@/components/jobs/choice-style";
import { JobsButton, Screen, fieldClass } from "@/components/jobs/ui";
import {
  buildInvoiceEmail,
  invoiceBodyHtml,
  invoiceGalleryLine,
  invoiceGalleryMissing,
  invoiceMailDate,
  invoiceMailDefaults,
  invoiceSentLabel,
  invoiceShowsCompleteToggle,
  invoiceTestRecipient,
  type InvoiceMailTicks,
  type InvoiceMailVariant,
} from "@/lib/platform/billing/invoice-mail";
import type { QuoteCompany } from "@/lib/platform/billing/quote-mail";

type ReportContext={draft:PlumbingReportDraft;photos:ReportPhotoChoice[];photoGalleryAvailable:boolean;fieldDrafts?:{attendanceDate:string;revision:number;updatedAt:string}[];fieldOrigin?:{attendanceDate:string;revision:number};requiresFieldDraftChoice?:boolean};
type ReviewedReport={liveEnabled:boolean;reviewHash:string;recipient:string;subject:string;text:string;reportPdfBase64:string;invoicePdfUrl:string;attachments:{kind:string;filename:string;byteSize:number;sha256:string}[]};
function openReviewedReport(report:ReviewedReport){
  const bytes=Uint8Array.from(atob(report.reportPdfBase64),c=>c.charCodeAt(0));
  const url=URL.createObjectURL(new Blob([bytes],{type:"application/pdf"}));
  const link=document.createElement("a");
  link.href=url;link.download=report.attachments.find(item=>item.kind==="companion")?.filename??"Plumbing_Report.pdf";
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60_000);
}

export function InvoiceEmailReview({
  business,
  jobId,
  title,
  address,
  testJob,
  invoiceNumber,
  pdfUrl,
  greetingName,
  invoiceType = "general",
  pmEmail = "",
  pmName = "",
  alreadySent = false,
  sentAt = "",
  prefill,
  tone = "jobs",
  onBack,
  onSent,
}: {
  business: QuoteCompany;
  jobId: string;
  title: string;
  address: string;
  testJob: boolean;
  invoiceNumber: string;
  pdfUrl: string;
  greetingName: string;
  invoiceType?: string;
  pmEmail?: string;
  pmName?: string;
  alreadySent?: boolean;
  sentAt?: string;
  prefill?: Partial<Record<keyof InvoiceMailTicks, string>>;
  tone?: "jobs" | "desk";
  onBack: () => void;
  onSent?: () => void;
}) {
  const desk = tone === "desk";
  const textClass = desk ? "text-sm text-slate-900" : "text-base";
  const field = desk ? "min-h-11 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" : `${fieldClass} py-3`;
  const showToggle = invoiceShowsCompleteToggle(invoiceType);
  const [variant, setVariant] = useState<InvoiceMailVariant>(showToggle ? "complete" : "non-complete");
  const [ticks, setTicks] = useState<InvoiceMailTicks>(() => invoiceMailDefaults(showToggle ? "complete" : "non-complete"));
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState("");
  const actionLock=useRef(false);
  const [reportContext,setReportContext]=useState<ReportContext|null>(null);
  const [reportDraft,setReportDraft]=useState<PlumbingReportDraft|null>(null);
  const [reportEditing,setReportEditing]=useState(false);
  const [reportChoosing,setReportChoosing]=useState(false);
  const [reportReview,setReportReview]=useState<{key:string;review:ReviewedReport}|null>(null);
  const canAddReport=!testJob&&!alreadySent&&invoiceType==="general"&&Boolean(pmEmail)&&Boolean(pdfUrl);
  const reportKey=JSON.stringify({business,jobId,invoiceNumber,address,pmEmail,variant,ticks,reportDraft});
  const reviewed=reportReview?.key===reportKey?reportReview.review:null;
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const [dryNote, setDryNote] = useState("");
  const [galleryUrl, setGalleryUrl] = useState("");
  const [galleryChecked, setGalleryChecked] = useState(false);
  const date = invoiceMailDate("");
  const preview = useMemo(() => buildInvoiceEmail({
    company: business,
    variant,
    greetingName,
    address,
    date,
    ticks,
    type: invoiceType,
    includePlumbingReport:Boolean(reportDraft),
  }), [address, business, date, greetingName, invoiceType, ticks, variant,reportDraft]);

  useEffect(()=>{
    setReportContext(null);setReportDraft(null);setReportReview(null);setReportEditing(false);setReportChoosing(false);setConfirm(false);
  },[business,jobId,invoiceNumber]);
  useEffect(() => {
    let cancel = false;
    postJobs<{ url?: string }>("/jobs/api/invoice", {
      mode: "invoiceGallery",
      business,
      jobId,
      title,
      address,
    }).then((result) => {
      if (cancel) return;
      const url = result.url ?? "";
      setGalleryUrl(url);
      setGalleryChecked(true);
      if (!url) return;
      setTicks((current) => {
        if (current.gallery.text.includes("https://")) return current;
        return { ...current, gallery: { ...current.gallery, text: invoiceGalleryLine(url) } };
      });
    }).catch(() => { if (!cancel) setGalleryChecked(true); });
    return () => { cancel = true; };
  }, [address, business, jobId, title]);

  function begin(action:string){if(actionLock.current)return false; actionLock.current=true;setBusy(action);setError("");return true}
  function finish(){actionLock.current=false;setBusy("")}
  const common={business,jobId,title,address,number:invoiceNumber,pdfUrl,variant,greetingName,date,ticks,type:invoiceType};
  async function editReport(){
    if(!canAddReport||!begin("Opening report"))return;
    setConfirm(false);
    try{
      const context=reportDraft&&reportContext?reportContext:await postJobs<ReportContext>("/jobs/api/invoice",{mode:"invoiceReportContext",...common});
      setReportContext(context);if(context.requiresFieldDraftChoice){setReportChoosing(true);setReportEditing(false);}else setReportEditing(true);
    }catch(reason){setError(reason instanceof JobsClientError?reason.message:"A report could not be prepared for this invoice.")}
    finally{finish()}
  }
  async function chooseFieldReport(attendanceDate:string){
    if(!begin("Opening attendance report"))return;
    try{
      const context=await postJobs<ReportContext>("/jobs/api/invoice",{mode:"invoiceReportContext",...common,fieldDraftDate:attendanceDate});
      if(context.requiresFieldDraftChoice)throw Error("Choose the attendance again.");
      setReportContext(context);setReportDraft(null);setReportReview(null);setReportChoosing(false);setConfirm(false);setReportEditing(true);
    }catch(reason){setError(reason instanceof Error?reason.message:"The attendance could not be opened.");}
    finally{finish();}
  }
  async function reviewReport(draft:PlumbingReportDraft){
    if(!begin("Preparing PDFs"))return;
    setReportDraft(draft);setReportReview(null);setConfirm(false);setReportEditing(false);
    try{
      const review=await postJobs<ReviewedReport>("/jobs/api/invoice",{mode:"invoiceReportPreview",...common,reportDelivery:{draft,...(reportContext?.fieldOrigin?{fieldOrigin:reportContext.fieldOrigin}:{})}});
      if(!review.reviewHash||review.attachments?.length!==2||!review.reportPdfBase64||review.recipient.toLowerCase()!==pmEmail.toLowerCase())throw new Error("The report review was incomplete.");
      setReportReview({key:JSON.stringify({business,jobId,invoiceNumber,address,pmEmail,variant,ticks,reportDraft:draft}),review});
    }catch(reason){setError(reason instanceof Error?reason.message:"The two attachments could not be verified.")}
    finally{finish()}
  }
  function choose(next: InvoiceMailVariant) {
    setVariant(next);
    setTicks((current) => {
      const fresh = invoiceMailDefaults(next);
      (Object.keys(fresh) as (keyof InvoiceMailTicks)[]).forEach((key) => {
        fresh[key] = { on: current[key].on, text: current[key].text || fresh[key].text };
      });
      return fresh;
    });
    setConfirm(false);
  }

  function toggle(key: keyof InvoiceMailTicks, on: boolean) {
    setTicks((current) => ({
      ...current,
      [key]: { on, text: current[key].text || (key === "gallery" && galleryUrl ? invoiceGalleryLine(galleryUrl) : prefill?.[key] || invoiceMailDefaults(variant)[key].text) },
    }));
    setConfirm(false);
  }

  async function suggest(key: keyof InvoiceMailTicks, label: string) {
    if(!begin("Writing"))return;
    try {
      const result = await postJobs<{ text: string }>("/jobs/api/invoice", {
        mode: "invoiceEmailSuggest",
        business,
        jobId,
        title,
        address,
        label,
        facts: [address, prefill?.[key] ?? "", ticks[key].text].filter(Boolean).join("\n"),
      });
      setTicks((current) => ({ ...current, [key]: { ...current[key], text: result.text || current[key].text } }));
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The line could not be written.");
    } finally {
      finish();
    }
  }

  async function dryRun() {
    if (!testJob || sent || busy || alreadySent) return;
    if(!begin("Checking"))return;
    try {
      const result = await postJobs<{ message: string }>("/jobs/api/invoice", {
        mode: "invoiceSend",
        business,
        jobId,
        title,
        address,
        number: invoiceNumber,
        pdfUrl,
        variant,
        greetingName,
        date,
        ticks,
        type: invoiceType,
        dryRun: true,
      });
      setDryNote(result.message);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The dry run did not finish. Nothing was emailed.");
    } finally {
      finish();
    }
  }

  async function send() {
    if (!confirm || sent || busy || alreadySent || (reportDraft&&!reviewed?.liveEnabled)) return;
    if(!begin("Sending"))return;
    try {
      const result = await postJobs<{ message: string; sent: boolean }>("/jobs/api/invoice", {
        mode: "invoiceSend",
        business,
        jobId,
        title,
        address,
        number: invoiceNumber,
        pdfUrl,
        variant,
        greetingName,
        date,
        ticks,
        type: invoiceType,
        confirm: true,
        ...(reportDraft&&reviewed?{reportDelivery:{draft:reportDraft,reviewHash:reviewed.reviewHash,...(reportContext?.fieldOrigin?{fieldOrigin:reportContext.fieldOrigin}:{})}}:{}),
      });
      if(!result.sent)throw new Error(result.message||"The message was not sent.");
      setSent(result.message);
      onSent?.();
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The email was not sent.");
      setConfirm(false);
    } finally {
      finish();
    }
  }

  const modules: { key: keyof InvoiceMailTicks; label: string }[] = [
    { key: "additional", label: "Additional work" },
    { key: "photos", label: "Site photos" },
    { key: "issues", label: "Issues noted" },
    { key: "custom", label: "Custom paragraph" },
    { key: "completed", label: "Completed list" },
    { key: "outstanding", label: "Outstanding list" },
    { key: "gallery", label: "Gallery link" },
  ];

  const action = (label: string, onClick: () => void, disabled = false) => desk
    ? <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" disabled={disabled} onClick={onClick}>{label}</button>
    : <JobsButton type="button" variant="outline" disabled={disabled} onClick={onClick}>{label}</JobsButton>;
  if(reportChoosing&&reportContext)return <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4"><h2 className="text-lg font-semibold">Choose an attendance report</h2><p className="text-sm text-slate-600">Select the saved attendance that belongs with this invoice, or prepare a separate report.</p>{error?<p role="alert" className="text-sm text-red-700">{error}</p>:null}{reportContext.fieldDrafts?.map(row=><JobsButton type="button" variant="outline" key={row.attendanceDate} disabled={Boolean(busy)} onClick={()=>void chooseFieldReport(row.attendanceDate)}>{row.attendanceDate} · revision {row.revision}</JobsButton>)}<JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={()=>void chooseFieldReport("new")}>Start a separate report</JobsButton><JobsButton type="button" variant="text" disabled={Boolean(busy)} onClick={()=>setReportChoosing(false)}>Back to email</JobsButton></div>;
  if(reportEditing&&reportContext&&reportContext.draft.billingEntity===business&&reportContext.draft.jobId.replace(/-/g,"")===jobId.replace(/-/g,""))return <PlumbingReportBuilder embedded={{initial:reportDraft??reportContext.draft,photos:reportContext.photos,photoGalleryAvailable:reportContext.photoGalleryAvailable,lockAttendanceDate:Boolean(reportContext.fieldOrigin),onUse:draft=>void reviewReport(draft),onCancel:()=>setReportEditing(false)}}/>;
  const body = (
      <div className={desk ? "flex flex-col gap-3" : "flex flex-col gap-4"}>
        <p className={textClass}>To: {testJob ? invoiceTestRecipient : pmEmail || "No property manager email"}</p>
        <p className={textClass}>Subject: {reviewed?.subject??preview.subject}</p>
        {showToggle ? <div className="flex gap-2">
          {desk ? <button type="button" aria-pressed={variant === "complete"} className={choiceButtonClass(variant === "complete", "desk")} onClick={() => choose("complete")}>Complete</button> : <JobsButton type="button" aria-pressed={variant === "complete"} variant={variant === "complete" ? "solid" : "outline"} onClick={() => choose("complete")}>Complete</JobsButton>}
          {desk ? <button type="button" aria-pressed={variant === "non-complete"} className={choiceButtonClass(variant === "non-complete", "desk")} onClick={() => choose("non-complete")}>Non-complete</button> : <JobsButton type="button" aria-pressed={variant === "non-complete"} variant={variant === "non-complete" ? "solid" : "outline"} onClick={() => choose("non-complete")}>Non-complete</JobsButton>}
        </div> : null}
        {modules.map((item) => (
          <div key={item.key} className="flex flex-col gap-2">
            <label className={desk ? "flex items-center gap-2 text-sm text-slate-900" : "flex min-h-14 items-center gap-3 text-base"}>
              <input type="checkbox" className={desk ? "h-4 w-4 accent-slate-900" : "h-6 w-6 accent-black"} checked={ticks[item.key].on} onChange={(event) => toggle(item.key, event.target.checked)} />
              {item.label}
            </label>
            {item.key === "gallery" && galleryChecked && !galleryUrl ? <p className={textClass}>{invoiceGalleryMissing}</p> : null}
            {ticks[item.key].on ? (
              <>
                <textarea value={ticks[item.key].text} onChange={(event) => setTicks((current) => ({ ...current, [item.key]: { ...current[item.key], text: event.target.value } }))} rows={3} className={field} />
                {testJob ? action("Suggest", () => void suggest(item.key, item.label), busy !== "") : null}
              </>
            ) : null}
          </div>
        ))}
        <section className="rounded-xl border border-slate-200 p-3">
          <p className="text-sm font-semibold">Attachments</p>
          <p className={textClass}>Tax Invoice: {invoiceNumber || "tax invoice"}.pdf</p>
          {canAddReport&&!reportDraft? action("Add service report",()=>void editReport(),Boolean(busy)):null}
          {reportContext?.fieldDrafts?.length? <div className="text-sm text-slate-600">{reportContext.fieldOrigin? `Loaded attendance ${reportContext.fieldOrigin.attendanceDate} · revision ${reportContext.fieldOrigin.revision}`:"Separate report"}{action("Reload or choose attendance",()=>setReportChoosing(true),Boolean(busy))}</div>:null}
          {reportDraft? <>
            <p className={textClass}>Service report selected. Both PDFs must be reviewed before sending.</p>
            {action("Edit report",()=>void editReport(),Boolean(busy))}
            {action("Remove report (invoice only)",()=>{if(window.confirm("Remove the report and send only the invoice?")){setReportDraft(null);setReportReview(null);setConfirm(false)}},Boolean(busy))}
            {!reviewed?action("Review both PDFs",()=>void reviewReport(reportDraft),Boolean(busy)):null}
          </>:null}
          {reviewed? <div className="mt-2 space-y-2 rounded-lg bg-slate-50 p-2">
            {reviewed.attachments.map(att=><div key={att.kind} className="text-sm"><p className="break-all font-semibold">{att.filename}</p><p>{Math.ceil(att.byteSize/1024)} KB</p></div>)}
            <a className="block text-sm underline" target="_blank" rel="noreferrer" href={reviewed.invoicePdfUrl}>Open verified Tax Invoice PDF</a>
            {action("Download reviewed report PDF",()=>openReviewedReport(reviewed),Boolean(busy))}
            <p className="text-sm">Verified recipient: {reviewed.recipient}</p>
            {!reviewed.liveEnabled?<p role="status" className="text-sm text-amber-800">Preview only: companion sending is not enabled. No email is sent.</p>:null}
          </div>:null}
        </section>
        <label className={desk ? "flex flex-col gap-1 text-xs font-medium text-slate-500" : "flex flex-col gap-2 text-base"}>
          Email
          <textarea readOnly value={reviewed?.text??preview.text} rows={16} className={field} />
          <EmailHtmlPreview text={reviewed?.text??preview.text} company={business} html={invoiceBodyHtml(reviewed?.text??preview.text, business)} />
        </label>
        {error ? <p className={textClass}>{error}</p> : null}
        {alreadySent ? <p className={textClass}>Already sent{invoiceSentLabel(sentAt) ? ` ${invoiceSentLabel(sentAt)}` : ""}. Nothing else will be sent.</p> : null}
        {dryNote ? <p className={textClass}>{dryNote}</p> : null}
        {sent ? <p className={textClass}>{sent}</p> : null}
        {!testJob && !pmEmail ? <p className={textClass}>This job has no property manager email. Send is off.</p> : null}
        {testJob && !alreadySent && !sent ? action("Dry run", () => void dryRun(), busy !== "") : null}
        {(testJob || pmEmail) && !alreadySent && !sent && !confirm ? (desk ? <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" disabled={busy !== "" || !pdfUrl || Boolean(reportDraft&&!reviewed?.liveEnabled)} onClick={() => setConfirm(true)}>Send</button> : <JobsButton type="button" disabled={busy !== "" || !pdfUrl || Boolean(reportDraft&&!reviewed?.liveEnabled)} onClick={() => setConfirm(true)}>Send</JobsButton>) : null}
        {(testJob || pmEmail) && !alreadySent && !sent && confirm ? (
          <>
            <p className={textClass}>Send {reportDraft?"both PDFs":"the tax invoice"} once to {testJob ? invoiceTestRecipient : pmEmail}?</p>
            {desk ? <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" disabled={busy !== ""||Boolean(reportDraft&&!reviewed?.liveEnabled)} onClick={() => void send()}>Send this email</button> : <JobsButton type="button" disabled={busy !== ""||Boolean(reportDraft&&!reviewed?.liveEnabled)} onClick={() => void send()}>Send this email</JobsButton>}
            <ActionHint id="invoiceSend" />
            {action("Back", () => setConfirm(false))}
          </>
        ) : null}
      </div>
  );
  if (desk) return <div className="flex flex-col gap-3 text-sm text-slate-900"><button type="button" className="w-fit text-sm font-semibold text-slate-900 underline" onClick={onBack}>Back</button>{body}</div>;
  return (
    <Screen title="Tax invoice email" back={<button type="button" className="min-h-11 text-base font-semibold underline" onClick={onBack}>Back</button>}>
      {body}
    </Screen>
  );
}
