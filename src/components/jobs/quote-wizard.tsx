"use client";

import { FenceInvoicePreview } from "./fence-invoice-preview";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { DictateButton } from "@/components/jobs/dictate-button";
import { ReviseBox } from "@/components/jobs/revise-box";
import { EmailHtmlPreview } from "@/components/jobs/email-preview";
import { ActionHint } from "@/components/jobs/action-hint";
import { PriceHintLine } from "@/components/jobs/price-hint";
import {ReportDocumentImport} from "./report-document-import";
import { ServicePricingWorkflow } from "@/components/jobs/service-pricing-workflow";
import { SnippetPicker } from "@/components/jobs/snippet-picker";
import { Alert, JobsButton, JobsLink, Screen, Spinner, fieldClass } from "@/components/jobs/ui";
import { appendDictation } from "@/lib/jobs-app/dictation";
import { appendQuoteNote, type QuoteSections } from "@/lib/jobs-app/draft-copy";
import { insertSnippetNotes } from "@/lib/jobs-app/notes-library";
import { bricksInclusiveAmount } from "@/lib/platform/billing/bricks";
import { quotePdfHref, quoteUpdateShouldSend, quoteUpdateTap } from "@/lib/platform/billing/quote-link";
import { amountsReady, notesWithPrice, showsQuotePdfCheck, type QuoteLine } from "@/lib/platform/billing/quote-flow";
import { manualFormalQuoteFields, quoteDescriptionFromDraft } from "@/lib/jobs-app/quote-draft-text";
import { actionHint } from "@/lib/job-action-hints";
import { DocumentWorkspace, DocumentDraftPreview, DocumentFileReview } from "./document-workspace";
import type {PriceSelection,PriceSnapshot} from "@/lib/platform/service-catalogue/library";
import type { Business } from "@/lib/jobs-app/types";

type Kind = "rough" | "inspection";
type Pricing = "one" | "two";

const empty = (): QuoteSections => ({
  serviceOverview: "",
  workItems: [
    { title: "", desc: "" },
    { title: "", desc: "" },
    { title: "", desc: "" },
  ],
  materials: "",
  notes: ["", "", ""],
});

function openQuotePdf(base64: string, name: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.open(url, "_blank", "noopener");
}

export function QuoteWizard({ business, jobId, title, address, customer, initialNotes = "", photos = "", pmText = "", jobContext = "", createEnabled = false, formalPairEnabled=false }: { business: Business; jobId: string; title: string; address: string; customer: string; initialNotes?: string; photos?: "" | "before"; pmText?: string; jobContext?: string; createEnabled?: boolean; formalPairEnabled?:boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState<Kind>("rough");
  const [fencePreview,setFencePreview]=useState(false);
  const [pricing, setPricing] = useState<Pricing>("one");
  const [brief, setBrief] = useState(initialNotes);
  const [description, setDescription] = useState("");
  const [catalogueReview,setCatalogueReview]=useState<{selection:PriceSelection;reviewHash:string}|null>(null);
  const [catalogueDraft,setCatalogueDraft]=useState(false);
  const [previewPrice,setPreviewPrice]=useState<PriceSnapshot|null>(null);
  const [sections, setSections] = useState<QuoteSections>(empty);
  const [step, setStep] = useState<"ask" | "edit" | "choose" | "review" | "ready">("ask");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [rounds, setRounds] = useState(0);
  const [emailText, setEmailText] = useState("");
  const [pdfUrl, setPdfUrl] = useState("");
  const quoteUpdateLock = useRef({ held: false });
  const [offer, setOffer] = useState<"email" | "formal" | "">("");
  const [threadId, setThreadId] = useState("");
  const [subject, setSubject] = useState("");
  const [scope, setScope] = useState("");
  const [lines, setLines] = useState<QuoteLine[]>([]);
  const [amount, setAmount] = useState("");
  const [totalEx, setTotalEx] = useState("");
  const [optionA, setOptionA] = useState("");
  const [optionB, setOptionB] = useState("");
  const [previewTo, setPreviewTo] = useState("");
  const [previewReply, setPreviewReply] = useState("");
  const [previewFile, setPreviewFile] = useState("");
  const [bricks, setBricks] = useState(false);
  const [tradeUrl, setTradeUrl] = useState("");
  const [amountLabel, setAmountLabel] = useState("");
  const [comment, setComment] = useState("");
  const [docUrl, setDocUrl] = useState("");
  const [draftFilled, setDraftFilled] = useState(false);
  const [docId, setDocId] = useState("");
  const [quoteId, setQuoteId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [errorLink, setErrorLink] = useState("");
  const [formalRecipient,setFormalRecipient]=useState("");
  const [deliveryChecked, setDeliveryChecked] = useState(false);
  const testQuote = showsQuotePdfCheck(title, address);
  const manualFields = manualFormalQuoteFields({ description, pricing, totalEx });
  const [formalPair,setFormalPair]=useState<{quoteLinkId:string;onlineUrl:string;pdfPath:string;quoteNumber:string;recipientEmail:string;emailText:string;emailHtml:string}|null>(null);

  function fail(reason: unknown) {
    if (reason instanceof JobsClientError && reason.status === 401) {
      router.push("/jobs/login");
      return;
    }
    setErrorLink(reason instanceof JobsClientError ? reason.notionUrl : "");
    if (reason instanceof JobsClientError && reason.quoteId) setQuoteId(reason.quoteId);
    if (reason instanceof JobsClientError && reason.docUrl) setDocUrl(reason.docUrl);
    setError(reason instanceof JobsClientError ? reason.message : "The server did not reply. Try again.");
  }

  async function writeSimple() {
    setBusy("Writing the email");
    setError("");
    try {
      const result = await postJobs<{ quoteId: string; text: string; subject: string; message: string }>("/jobs/api/quote", {
        mode: "quoteSimple",
        business,
        jobId,
        title,
        address,
        customer,
        description,
        amount: totalEx,
      });
      setQuoteId(result.quoteId);
      setEmailText(result.text);
      setSubject(result.subject);
      setOffer("email");
      setMessage(result.message);
      setStep("ready");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function createFormalFromCatalogue(){
    if(!catalogueReview||!description.trim()||pricing!=="one"||!createEnabled)return;
    setBusy("Creating reviewed quotation");setError("");
    try{
      const result=await postJobs<{quoteId:string;docId:string;docUrl:string;message:string}>("/jobs/api/quote",{mode:"quoteCreate",business,jobId,title,address,pricing:"one",cataloguePricing:catalogueReview,catalogueScope:description.trim()});
      setCatalogueDraft(true);setQuoteId(result.quoteId);setDocId(result.docId);setDocUrl(result.docUrl);setOffer("formal");setDeliveryChecked(false);setMessage(result.message);setStep("ready");
    }catch(reason){fail(reason);}finally{setBusy("");}
  }

  async function createFormalFromWords() {
    if (!manualFields || !createEnabled) return;
    setBusy("Creating the quote");
    setError("");
    try {
      const result = await postJobs<{ quoteId?: string; docId?: string; docUrl: string; message: string }>("/jobs/api/quote", {
        mode: "quoteCreate", business, jobId, title, address, customer,
        ...manualFields,
      });
      setSections(manualFields.sections);
      setQuoteId(result.quoteId ?? "");
      setDocId(result.docId ?? "");
      setDocUrl(result.docUrl);
      setOffer("formal");
      setDeliveryChecked(false);
      setMessage(result.message + " Review the document before preparing delivery. Nothing was sent.");
      setStep("ready");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  // Read-only delivery preview after the draft exists. Never copy a newly typed
  // amount into the cover email: a reused/edited document may have different totals.
  async function checkFormalDelivery() {
    setBusy("Checking delivery method");
    setError("");
    try {
      const result = await postJobs<{ text: string; subject: string; bricks?: boolean; tradeUrl?: string }>("/jobs/api/quote", {
        mode: "quotePreview", business, jobId, title, address, kind: "formal",
        threadId, subject: subject || `Quote for ${address}`,
        description: [jobContext, brief].filter(Boolean).join("\n\n"),
      });
      if (typeof result.bricks !== "boolean") throw new Error("Delivery method could not be verified.");
      setBricks(result.bricks);
      setTradeUrl(result.tradeUrl ?? "");
      setDeliveryChecked(true);
      if (!result.bricks) {
        setEmailText(result.text);
        setSubject(result.subject);
      }
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function draft() {
    setBusy("Drafting the quote");
    setError("");
    setErrorLink("");
    try {
      const result = await postJobs<{ sections: QuoteSections; suggestions?: string[] }>("/jobs/api/quote", {
        mode: "quoteDraft",
        business,
        jobId,
        title,
        kind,
        pricing,
        brief: [description.trim(), brief.trim()].filter(Boolean).join("\n\n"),
        photos,
        pmText,
      });
      setSections(result.sections);
      setSuggestions(result.suggestions ?? []);
      const filled = quoteDescriptionFromDraft(result.sections);
      if (filled) setDescription(filled);
      setDraftFilled(true);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function revise(note: string) {
    setBusy("Rewriting");
    setError("");
    setErrorLink("");
    try {
      const result = await postJobs<{ sections: QuoteSections; suggestions?: string[] }>("/jobs/api/quote", {
        mode: "quoteRevise",
        business,
        jobId,
        title,
        brief,
        message: note,
        sections,
      });
      setSections(result.sections);
      setSuggestions(result.suggestions ?? []);
      setRounds((count) => count + 1);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  function updateFromDoc() {
    if(catalogueDraft){setError("Use Prepare formal PDF + link for the reviewed quotation; the original price is protected.");return;}
    if (!quoteUpdateShouldSend(docId, quoteUpdateLock.current)) return;
    setBusy("Reading the doc");
    setError("");
    void postJobs<{ message: string; pdfId?: string; pdfUrl?: string }>("/jobs/api/quote", {
      mode: "quoteRefresh",
      business,
      jobId,
      title,
      address,
      docId,
      number: quoteId,
    }).then((result) => {
      setMessage(result.message);
      const href = quotePdfHref(result);
      if (href) setPdfUrl(href);
    }).catch((reason) => fail(reason)).finally(() => {
      quoteUpdateLock.current.held = false;
      setBusy("");
    });
  }

  async function searchPm() {
    setBusy("Searching the PM email");
    setError("");
    try {
      const result = await postJobs<{ work: string; threadId: string; subject: string }>("/jobs/api/quote", {
        mode: "quotePmSearch",
        business,
        jobId,
        title,
        address,
        description: brief,
        pmEmail: pmText.includes("@") ? pmText : "",
      });
      if (result.threadId) setThreadId(result.threadId);
      if (result.subject) setSubject(result.subject);
      if (result.work && !brief.includes(result.work)) setBrief((current) => `${current}${current ? "\n\n" : ""}${result.work}`);
      if (!result.work) setError("No PM email is stored for this job.");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function prepareEmail() {
    setBusy("Writing the email quote");
    setError("");
    try {
      const result = await postJobs<{ quote: { scope: string; lines: QuoteLine[]; amount: string; text: string }; sent: boolean }>("/jobs/api/quote", {
        mode: "quoteEmail",
        business,
        jobId,
        title,
        address,
        customer,
        kind,
        pricing,
        brief,
      });
      const chosen = pricing === "two" ? optionA : totalEx;
      const preview = await postJobs<{ text: string; subject: string; sent: boolean; bricks?: boolean; tradeUrl?: string; amountLabel?: string; comment?: string; to?: string; reply?: string; attachment?: string; threadId?: string }>("/jobs/api/quote", {
        mode: "quotePreview",
        business,
        jobId,
        title,
        address,
        kind: "email",
        subject: subject || `Quote for ${address}`,
        description: brief,
        threadId,
        scope: result.quote.scope,
        lines: result.quote.lines,
        amount: chosen,
        optionB: pricing === "two" ? optionB : "",
      });
      setAmount(chosen);
      if (preview.threadId) setThreadId(preview.threadId);
      setScope(result.quote.scope);
      setLines(result.quote.lines);
      setSubject(preview.subject);
      setEmailText(preview.text);
      setBricks(preview.bricks === true);
      setTradeUrl(preview.tradeUrl ?? "");
      setAmountLabel(preview.amountLabel ?? "");
      setComment(preview.comment ?? result.quote.scope);
      setPreviewTo(preview.to ?? "");
      setPreviewReply(preview.reply ?? "");
      setPreviewFile(preview.attachment ?? "");
      setOffer("email");
      setMessage("Nothing is sent until you press Send.");
      setStep("review");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function prepareFormal() {
    setBusy("Creating the quote");
    setError("");
    try {
      const chosen = pricing === "two" ? optionA : totalEx;
      const priceLine = pricing === "two"
        ? `Option A: ${bricksInclusiveAmount(optionA)} including GST. Option B: ${bricksInclusiveAmount(optionB)} including GST.`
        : `Total: ${bricksInclusiveAmount(totalEx)} including GST.`;
      const result = await postJobs<{ status: string; quoteId?: string; docId?: string; docUrl: string; message: string }>("/jobs/api/quote", {
        mode: "quoteCreate",
        business,
        jobId,
        title,
        address,
        customer,
        pricing,
        amount: chosen,
        optionB: pricing === "two" ? optionB : "",
        sections: { ...sections, notes: notesWithPrice(sections.notes, priceLine) },
      });
      const preview = await postJobs<{ text: string; subject: string; bricks?: boolean; tradeUrl?: string; amountLabel?: string; comment?: string; to?: string; reply?: string; attachment?: string; threadId?: string }>("/jobs/api/quote", {
        mode: "quotePreview",
        business,
        jobId,
        title,
        address,
        kind: "formal",
        subject: subject || `Quote for ${address}`,
        description: brief,
        threadId,
        scope: sections.serviceOverview,
        amount: chosen,
        optionB: pricing === "two" ? optionB : "",
      });
      setAmount(chosen);
      if (preview.threadId) setThreadId(preview.threadId);
      setQuoteId(result.quoteId ?? "");
      setDocUrl(result.docUrl);
      setDocId(result.docId ?? "");
      setSubject(preview.subject);
      setEmailText(preview.text);
      setBricks(preview.bricks === true);
      setTradeUrl(preview.tradeUrl ?? "");
      setAmountLabel(preview.amountLabel ?? "");
      setComment(preview.comment ?? sections.serviceOverview);
      setPreviewTo(preview.to ?? "");
      setPreviewReply(preview.reply ?? "");
      setPreviewFile(preview.attachment ?? "quote.pdf");
      setOffer("formal");
      setMessage("Nothing is sent until you press Send.");
      setStep("review");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function checkPdf() {
    setBusy("Checking the PDF");
    setError("");
    try {
      const result = await postJobs<{ message: string; sent: boolean; pdfBase64?: string }>("/jobs/api/quote", {
        mode: "quotePdfCheck",
        business,
        jobId,
        title,
        address,
        docId,
        amount,
        optionB: pricing === "two" ? optionB : "",
      });
      setMessage(result.message);
      if (result.pdfBase64) openQuotePdf(result.pdfBase64, `${quoteId || "quote"}.pdf`);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function prepareFormalPair(){
    setBusy("Preparing formal PDF and online link");setError("");
    try{
      const pair=await postJobs<{quoteLinkId:string;onlineUrl:string;pdfPath:string;quoteNumber:string;recipientEmail:string;emailText:string;emailHtml:string;subject:string;message:string}>("/jobs/api/quotes/online/formal",{business,jobId,quoteId,docId,recipientEmail:formalRecipient});
      setFormalPair(pair);setPdfUrl("");setMessage(pair.message);setEmailText(pair.emailText);setSubject(pair.subject);
    }catch(reason){fail(reason)}finally{setBusy("")}
  }

  async function downloadFormalEmail(){
    if(!formalPair)return;
    setBusy("Preparing email draft");setError("");
    try{
      const token=new URL(formalPair.onlineUrl).pathname.split("/").pop();
      const r=await fetch("/jobs/api/quotes/online/formal/email",{method:"POST",headers:{"content-type":"application/json"},cache:"no-store",body:JSON.stringify({quoteLinkId:formalPair.quoteLinkId,token})});
      if(!r.ok)throw new Error("Email draft unavailable");
      const url=URL.createObjectURL(await r.blob());const a=document.createElement("a");a.href=url;a.download=formalPair.quoteNumber+".eml";a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
    }catch{setError("Email draft unavailable. You can still download the original PDF and copy the email.")}finally{setBusy("")}
  }

  async function sendReview() {
    setBusy("Sending");
    setError("");
    try {
      const result = await postJobs<{ sent: boolean; message: string; to: string }>("/jobs/api/quote", {
        mode: "quoteSend",
        business,
        jobId,
        title,
        address,
        kind: offer,
        subject,
        threadId,
        scope,
        lines,
        amount,
        optionB: pricing === "two" ? optionB : "",
        docId,
        description: brief,
        bricks,
      });
      setMessage(result.message);
      setStep("ready");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  function setItem(index: number, field: "title" | "desc", value: string) {
    setSections((current) => ({
      ...current,
      workItems: current.workItems.map((item, itemIndex) => (itemIndex === index ? { ...item, [field]: value } : item)),
    }));
  }

  const readyEmail = offer !== "formal" || Boolean(formalPair || pdfUrl);
  const formalPairPanel = (formalPairEnabled&&!testQuote&&offer==="formal"&&docId&&quoteId&&pricing==="one"&&!bricks?<section className="rounded-2xl border border-neutral-300 p-4 space-y-3">
            <p className="font-semibold">Formal PDF + online confirmation</p>
            {formalPair?<><p className="text-sm">Prepared for {formalPair.recipientEmail}. Nothing was emailed.</p><a className="block underline" href={formalPair.pdfPath} download>Download {formalPair.quoteNumber}.pdf</a><a className="block underline" href={formalPair.onlineUrl} referrerPolicy="no-referrer">Online quotation</a><JobsButton type="button" variant="outline" onClick={()=>void navigator.clipboard.writeText(formalPair.emailText)}>Copy email with online link</JobsButton><JobsButton type="button" onClick={()=>void downloadFormalEmail()}>Download email draft + PDF</JobsButton><p className="text-sm">Open the EML in a compatible mail app; otherwise copy the email and attach the frozen PDF above. Nothing has been sent.</p></>:<><label className="block text-sm">Confirm recipient email<input type="email" className={fieldClass} value={formalRecipient} onChange={e=>setFormalRecipient(e.target.value)} placeholder="PM email"/></label><JobsButton type="button" variant="outline" onClick={()=>void prepareFormalPair()} disabled={!formalRecipient.includes("@")}>Prepare PDF + online link</JobsButton><p className="text-sm">Use after final edits. Original formal PDF and online link are tied to this version.</p></>}
          </section>:null);

  return (
    <Screen title="Quote" wide back={<a href={`/jobs/job/${jobId}?business=${business}`} target="_blank" rel="noopener noreferrer" className="min-h-11 text-base font-semibold underline">Job</a>}>
      {busy ? <Spinner label={busy} /> : null}
      {error ? (
        <Alert>
          {error}
          {quoteId ? <> Quote {quoteId}.</> : null}
          {errorLink ? (
            <>
              {" "}
              <a href={errorLink} className="font-semibold underline" target="_blank" rel="noopener noreferrer">Open the Notion quote page</a>
            </>
          ) : null}
          {docUrl ? (
            <>
              {" "}
              <a href={docUrl} className="font-semibold underline" target="_blank" rel="noopener noreferrer">Open doc</a>
            </>
          ) : null}
        </Alert>
      ) : null}
      {step==="ask"&&!busy&&fencePreview?<FenceInvoicePreview jobId={jobId} clientName={customer} address={address} documentKind="quote" onBack={()=>setFencePreview(false)}/>:null}
      {step === "ask" && !busy && !fencePreview ? (
        <DocumentWorkspace preview={<DocumentDraftPreview business={business} kind="Quote" address={address||title} customer={customer} wording={description} price={pricing==="one"?previewPrice:null} manualTotal={pricing==="one"&&amountsReady("one",{one:totalEx,a:"",b:""})?bricksInclusiveAmount(totalEx):undefined}/>}>
        <div className="flex flex-col gap-3">
          <p className="text-base">{title || address}</p>
          {business==="emoro"&&testQuote&&process.env.NEXT_PUBLIC_ORO_FENCE_INVOICE_CANDIDATE==="1"?<JobsButton type="button" variant="outline" onClick={()=>setFencePreview(true)}>Shared boundary fence (TEST preview)</JobsButton>:null}
          <label className="flex flex-col gap-2 text-base">
            Description
            <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={6} className={`${fieldClass} min-h-40 py-3`} placeholder="What this quote covers. Type it here. It is not taken from the job." />
          </label>
          <ReportDocumentImport business={business} jobId={jobId} kind="quote" onUse={value=>{if(value.kind==="quote"){setDescription(value.scope);setCatalogueReview(null);setPreviewPrice(null);}}}/>
          <PriceHintLine business={business} text={`${description} ${brief}`} />
          <ServicePricingWorkflow business={business} jobId={jobId} documentKind="quote" onVerified={setCatalogueReview} onInvalidate={()=>setCatalogueReview(null)} onSnapshot={setPreviewPrice}/>
          {catalogueReview&&pricing==="one"?<JobsButton type="button" disabled={!createEnabled||!description.trim()} onClick={()=>void createFormalFromCatalogue()}>Create quote from reviewed prices</JobsButton>:null}
          <div className="grid grid-cols-2 gap-2">
            <JobsButton type="button" aria-pressed={pricing === "one"} variant={pricing === "one" ? "solid" : "outline"} onClick={() => setPricing("one")}>One price</JobsButton>
            <JobsButton type="button" aria-pressed={pricing === "two"} variant={pricing === "two" ? "solid" : "outline"} onClick={() => setPricing("two")}>Two options</JobsButton>
          </div>
          {pricing === "one" ? <label className="flex flex-col gap-2 text-base">
            Amount ex GST
            <input value={totalEx} onChange={(event) => setTotalEx(event.target.value)} inputMode="decimal" className={fieldClass} placeholder="300.00" />
            {amountsReady("one", { one: totalEx, a: "", b: "" }) ? <span>Including GST {bricksInclusiveAmount(totalEx)}</span> : null}
          </label> : <p className="rounded-xl bg-neutral-100 p-3 text-sm">Two-option documents require the existing range template to be checked. Manual creation is paused for this format to prevent incorrect prices. Select One price to continue, or use your existing two-option template separately.</p>}
          <DictateButton onText={(said) => setDescription((current) => appendDictation(current, said))} />
          <JobsButton type="button" disabled={!createEnabled || !manualFields || Boolean(catalogueReview)} onClick={() => void createFormalFromWords()}>Create formal quote</JobsButton>
          {!createEnabled ? <p className="text-xs text-neutral-500">{actionHint("quoteCreateOff")}</p> : pricing === "one" && !manualFields ? <p className="text-xs text-neutral-500">Enter the description and amount.</p> : null}
          {testQuote && pricing === "one" ? <JobsButton type="button" variant="outline" disabled={!manualFields} onClick={() => void writeSimple()}>Write TEST email quote</JobsButton> : null}
          {draftFilled ? <p className="text-xs text-neutral-500">{actionHint("quoteDraftDone")}</p> : null}
          <p className="text-base">You send the email yourself. Nothing is emailed from here.</p>
          <details className="space-y-3">
            <summary className="cursor-pointer text-sm font-semibold">Optional drafting assistance</summary>
          <JobsButton type="button" aria-pressed={kind === "rough"} variant={kind === "rough" ? "solid" : "outline"} onClick={() => setKind("rough")}>Rough quote</JobsButton>
          <JobsButton type="button" aria-pressed={kind === "inspection"} variant={kind === "inspection" ? "solid" : "outline"} onClick={() => setKind("inspection")}>After inspection</JobsButton>
          <label className="flex flex-col gap-2 text-base">
            Notes
            <textarea value={brief} onChange={(event) => setBrief(event.target.value)} rows={6} className={`${fieldClass} min-h-40 py-3`} placeholder="Work order, photos, or what you saw. Chinese or English is fine." />
          </label>
          <DictateButton onText={(said) => setBrief((current) => appendDictation(current, said))} />
          <JobsButton type="button" disabled={!description.trim() && !brief.trim() && !photos && !pmText.trim()} onClick={() => void draft()}>Draft with AI (optional)</JobsButton>
          {!description.trim() && !brief.trim() && !photos && !pmText.trim() ? <p className="text-xs text-neutral-500">{actionHint("quoteDraftNeed")}</p> : null}
          <JobsButton type="button" variant="outline" onClick={() => void searchPm()}>Search PM email</JobsButton>
          </details>
        </div>
        </DocumentWorkspace>
      ) : null}
      {step === "edit" && !busy ? (
        <DocumentWorkspace preview={<DocumentDraftPreview business={business} kind="Quote" address={address||title} customer={customer} wording={[quoteDescriptionFromDraft(sections),sections.materials,...sections.notes].filter(Boolean).join("\n\n")} manualTotal={pricing==="one"&&amountsReady("one",{one:totalEx,a:"",b:""})?bricksInclusiveAmount(totalEx):undefined}/>}>
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-2 text-base">
            Service overview
            <textarea value={sections.serviceOverview} onChange={(event) => setSections({ ...sections, serviceOverview: event.target.value })} rows={4} className={`${fieldClass} py-3`} />
          </label>
          {sections.workItems.map((item, index) => (
            <div key={index} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
              <p className="text-base font-semibold">Work item {index + 1}</p>
              <input value={item.title} onChange={(event) => setItem(index, "title", event.target.value)} placeholder="Title" className={fieldClass} />
              <textarea value={item.desc} onChange={(event) => setItem(index, "desc", event.target.value)} rows={3} className={`${fieldClass} py-3`} />
            </div>
          ))}
          <label className="flex flex-col gap-2 text-base">
            Main materials
            <textarea value={sections.materials} onChange={(event) => setSections({ ...sections, materials: event.target.value })} rows={2} className={`${fieldClass} py-3`} />
          </label>
          {sections.notes.map((note, index) => (
            <label key={index} className="flex flex-col gap-2 text-base">
              Note {index + 1}
              <textarea value={note} onChange={(event) => setSections({ ...sections, notes: sections.notes.map((row, item) => (item === index ? event.target.value : row)) })} rows={2} className={`${fieldClass} py-3`} />
            </label>
          ))}
          <SnippetPicker business={business} onInsert={(text) => setSections((current) => ({ ...current, notes: insertSnippetNotes(current.notes, text) }))} />
          {suggestions.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className="text-lg font-semibold">Suggested additions</p>
              {suggestions.map((item) => (
                <button
                  key={item}
                  type="button"
                  className="min-h-11 rounded-2xl border border-black px-3 text-left text-base"
                  onClick={() => {
                    setSections((current) => ({ ...current, notes: appendQuoteNote(current.notes, item) }));
                    setSuggestions((current) => current.filter((row) => row !== item));
                  }}
                >
                  {item}
                </button>
              ))}
            </div>
          ) : null}
          {pricing === "one" ? (
            <label className="flex flex-col gap-2 text-base">
              Total ex GST
              <input value={totalEx} onChange={(event) => setTotalEx(event.target.value)} inputMode="decimal" className={fieldClass} placeholder="150.00" />
              {amountsReady("one", { one: totalEx, a: "", b: "" }) ? <span>Including GST {bricksInclusiveAmount(totalEx)}</span> : null}
              <PriceHintLine business={business} text={`${sections.serviceOverview} ${sections.workItems.map((item) => `${item.title} ${item.desc}`).join(" ")} ${description}`} />
            </label>
          ) : (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-2 text-base">
                Option A ex GST
                <input value={optionA} onChange={(event) => setOptionA(event.target.value)} inputMode="decimal" className={fieldClass} placeholder="150.00" />
                {amountsReady("one", { one: optionA, a: "", b: "" }) ? <span>Including GST {bricksInclusiveAmount(optionA)}</span> : null}
              </label>
              <label className="flex flex-col gap-2 text-base">
                Option B ex GST
                <input value={optionB} onChange={(event) => setOptionB(event.target.value)} inputMode="decimal" className={fieldClass} placeholder="220.00" />
                {amountsReady("one", { one: optionB, a: "", b: "" }) ? <span>Including GST {bricksInclusiveAmount(optionB)}</span> : null}
              </label>
              <PriceHintLine business={business} text={`${sections.serviceOverview} ${sections.workItems.map((item) => `${item.title} ${item.desc}`).join(" ")} ${description}`} />
            </div>
          )}
          <ReviseBox busy={false} rounds={rounds} onRevise={(note) => void revise(note)} />
          {createEnabled ? null : <p className="text-base">Create is switched off. The quote draft stays on this screen.</p>}
          <JobsButton type="button" disabled={!amountsReady(pricing, { one: totalEx, a: optionA, b: optionB })} onClick={() => setStep("choose")}>Generate</JobsButton>
        </div>
        </DocumentWorkspace>
      ) : null}
      {step === "choose" && !busy ? (
        <div className="flex flex-col gap-3">
          <p className="text-base">Send this as an email quote, or as a formal quote with a PDF.</p>
          <JobsButton type="button" onClick={() => void prepareEmail()}>Email quote</JobsButton>
          <ActionHint id="quoteEmail" />
          <JobsButton type="button" variant="outline" disabled={!createEnabled} onClick={() => void prepareFormal()}>Formal quote</JobsButton>
          <ActionHint id="quoteFormal" />
          {createEnabled ? null : <p className="text-base">The Word quote is switched off. The email quote can still be prepared.</p>}
        </div>
      ) : null}
      {step === "review" && !busy ? (
        <div className="flex flex-col gap-3">
          <p className="text-base">To: {previewTo || "test inbox"}</p>
          <p className="text-base">Subject: {subject}</p>
          <p className="text-base">{previewReply || "New email"}</p>
          {previewFile ? <p className="text-base">Attachment: {previewFile}</p> : null}
          {offer === "formal" && docUrl ? <JobsLink href={docUrl} variant="outline">{formalPair?"View source document (issued PDF stays frozen)":"Open in Google Docs"}</JobsLink> : null}
          {formalPairPanel}
          <p className="text-base">Read it first. You send it yourself. Nothing is emailed from here.</p>
          <textarea readOnly value={emailText} rows={12} className={`${fieldClass} py-3`} />
          <EmailHtmlPreview text={emailText} company={business === "emporo" ? "emporo" : "emoro"} html={formalPair?.emailHtml} />
          {bricks && tradeUrl ? <a href={tradeUrl} className="flex min-h-14 items-center justify-center rounded-2xl border border-black text-lg font-semibold" target="_blank" rel="noopener noreferrer">Open in B+A</a> : null}
          {bricks ? (
            <div className="flex flex-col gap-2">
              <JobsButton type="button" variant="outline" onClick={() => void navigator.clipboard?.writeText(amountLabel)}>Copy amount</JobsButton>
              <JobsButton type="button" variant="outline" onClick={() => void navigator.clipboard?.writeText(comment)}>Copy comment</JobsButton>
            </div>
          ) : null}
        </div>
      ) : null}
      {step === "ready" && !busy ? (
        <DocumentWorkspace preview={<DocumentFileReview pdfHref={formalPair?.pdfPath||pdfUrl} sourceHref={docUrl}/>}>
        <div className="flex flex-col gap-4">
          <p className="text-lg font-semibold">{message || "Quote draft is ready."}</p>
          {readyEmail && emailText ? <textarea readOnly value={emailText} rows={10} className={`${fieldClass} py-3`} /> : null}
          {readyEmail && emailText ? <EmailHtmlPreview text={emailText} company={business === "emporo" ? "emporo" : "emoro"} html={formalPair?.emailHtml} /> : null}
          {quoteId ? <p className="text-base">{quoteId}</p> : null}
          {readyEmail && emailText && !formalPair ? <JobsButton type="button" variant="outline" onClick={() => void navigator.clipboard?.writeText(emailText)}>Copy email</JobsButton> : null}
          {docUrl ? <JobsLink href={docUrl} variant="outline">{formalPair ? "View source document (issued PDF stays frozen)" : "Edit doc"}</JobsLink> : null}
          {pdfUrl && !formalPair ? <JobsLink key={pdfUrl} href={pdfUrl} variant="outline">PDF</JobsLink> : null}
          {docUrl && !formalPair ? <JobsButton type="button" variant="outline" className="touch-manipulation" onPointerDown={(event) => { event.currentTarget.dataset.tapY = String(event.clientY); }} onPointerUp={(event) => { if (quoteUpdateTap(Number(event.currentTarget.dataset.tapY ?? event.clientY), event.clientY)) updateFromDoc(); }} onClick={() => updateFromDoc()}>Update</JobsButton> : null}
          {offer === "formal" && docUrl && !deliveryChecked && !formalPair ? <JobsButton type="button" variant="outline" onClick={() => void checkFormalDelivery()}>Prepare delivery</JobsButton> : null}
          {offer === "formal" && deliveryChecked && bricks ? <p className="text-sm">This job uses B+A. Review the document and use the existing B+A quotation workflow. No online link has been prepared.</p> : null}
          {offer === "formal" && deliveryChecked && !bricks ? formalPairPanel : null}
          {offer === "formal" && deliveryChecked && !bricks && !formalPair && !pdfUrl ? <p className="text-sm">Use Update to generate the PDF for manual delivery. A verified PDF and online link can also be prepared when available.</p> : null}
          {quoteId && showsQuotePdfCheck(title, address) ? <JobsButton type="button" variant="outline" onClick={() => void postJobs<{ message?: string }>("/jobs/api/quote", { mode: "quoteAccept", business, jobId, title, address, number: quoteId }).then((result) => setMessage(result.message || "Saved as accepted.")).catch((reason) => fail(reason))}>Mark accepted</JobsButton> : null}
          {offer === "email" && quoteId ? <><JobsButton type="button" variant="outline" onClick={() => void postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteMarkSent", business, jobId, title, address, number: quoteId }).then((result) => setMessage(result.message)).catch((reason) => fail(reason))}>Mark sent</JobsButton><ActionHint id="quoteMarkSent" /></> : null}
        </div>
        </DocumentWorkspace>
      ) : null}
    </Screen>
  );
}
