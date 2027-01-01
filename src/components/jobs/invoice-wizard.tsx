"use client";

import { FenceInvoicePreview } from "./fence-invoice-preview";
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { DictateButton } from "@/components/jobs/dictate-button";
import { InvoiceEmailReview } from "@/components/jobs/invoice-email";
import { ReviseBox } from "@/components/jobs/revise-box";
import { ActionHint } from "@/components/jobs/action-hint";
import { PriceHintLine } from "@/components/jobs/price-hint";
import { DocumentWorkspace, DocumentDraftPreview, DocumentFileReview } from "./document-workspace";
import type { PriceSelection, PriceSnapshot } from "@/lib/platform/service-catalogue/library";
import { ReportDocumentImport } from "./report-document-import";
import { ServicePricingWorkflow } from "@/components/jobs/service-pricing-workflow";
import { SnippetPicker } from "@/components/jobs/snippet-picker";
import type { InvoiceWorkspaceState } from "@/lib/jobs-app/invoice-workspace";
import { choiceButtonClass } from "@/components/jobs/choice-style";
import { Alert, JobsButton, JobsLink, Screen, Spinner, fieldClass } from "@/components/jobs/ui";
import {
  amountLayoutLabel,
  amountLayouts,
  invoiceDictationHint,
  invoiceDraftKey,
  scopedInvoiceDraftKey,
  invoiceLeavePrompt,
  invoiceNumberToShow,
  invoiceTypeLabel,
  invoiceTypes,
  manualInvoiceContentReady,
  nativeInvoiceChoiceLabel,
  nativeInvoiceTypeList,
  isAmountLayout,
  isNotesMode,
  isQaChoice,
  type AmountLayout,
  type InvoiceTask,
  type InvoiceType,
  type NotesMode,
  type QaChoice,
} from "@/lib/jobs-app/invoice";
import { formatInvoiceNarrative, parseInvoiceNarrative } from "@/lib/jobs-app/invoice-narrative";
import { appendDictation } from "@/lib/jobs-app/dictation";
import { readInvoiceHandoff } from "@/lib/jobs-app/leave-draft";
import type { Business } from "@/lib/jobs-app/types";
import { invoiceKeptNote, invoiceModulesOff, optionalModulesFor, type InvoiceModules } from "@/lib/platform/billing/invoice-copy";
import { quoteFileLink } from "@/lib/platform/billing/quote-link";
import type { EmailQuote } from "@/lib/platform/billing/quote-flow";

function WizardButton({ desk, variant = "solid", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { desk: boolean; variant?: "solid" | "outline" | "text" }) {
  if (!desk) return <JobsButton variant={variant} {...props} />;
  return <button className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" {...props} />;
}

function googleDocId(url: string): string {
  return /\/document\/d\/([A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "";
}

type Step = "type" | "context" | "dictate" | "edit" | "ready";

type ContextBody = {
  ok: true;
  suggestedNumber: string;
  numberNote: string;
  customer: { name: string };
  property: { name: string };
  existingInvoice: { number: string; status: string; url: string };
  reuseExistingPage: boolean;
  photoNotes?: string;
  photoOptions?: string[];
  priorInvoices?: string[];
  numberHint?: string;
  stageAmountsReady?: boolean;
};

type DraftBody = {
  ok: true;
  draft: {
    primaryObjective: string;
    tasks: InvoiceTask[];
    recommendation: string;
    notesText: string;
    suggestedClauses: string[];
    qaBox: QaChoice | "";
    amountLayoutSuggestion: AmountLayout | "";
    scopeArea: string;
    depositObjective: string;
    conditions: string[];
    missing: string[];
    questions: string[];
  };
  suggestions?: string[];
  amountSuggestion?: string;
};

type CreatedBody = {
  ok: true;
  status: "created" | "exists" | "pending" | "skipped";
  invoicePageId: string;
  notionUrl: string;
  invoiceNumber: string;
  docUrl: string;
  templateCheck: string;
  isTest: boolean;
  message: string;
  amountSuggestion?: string;
  stageFilled?: boolean;
  cataloguePricingCreated?: boolean;
};

type Saved = {
  jobId: string;
  step: Step;
  manualDraft: boolean;
  invoiceType: InvoiceType;
  invoiceNumber: string;
  clientName: string;
  address: string;
  numberNote: string;
  numberHint: string;
  existingWarning: string;
  dictation: string;
  photoOptions: { label: string; on: boolean }[];
  primaryObjective: string;
  tasks: InvoiceTask[];
  narrativeBuffer: string | null;
  catalogueMode: boolean;
  cataloguePricing: {selection:PriceSelection;reviewHash:string}|null;
  recommendationOn: boolean;
  recommendation: string;
  notesMode: NotesMode;
  notesText: string;
  clauses: string[];
  qaBox: QaChoice;
  missing: string[];
  questions: string[];
  amountLayout: AmountLayout;
  labourLabel: string;
  keepCallout: boolean;
  variationDesc: string;
  scopeArea: string;
  depositObjective: string;
  conditions: { text: string; on: boolean }[];
  suggestions: string[];
  rounds: number;
  docUrl: string;
  pdfUrl: string;
  notionUrl: string;
  createdMessage: string;
  templateCheck: string;
  isTest: boolean;
  amountSuggestion: string;
  modules: InvoiceModules;
  priorInvoices: string[];
  stageAmountsReady: boolean;
};

function blank(jobId: string, clientName: string, address: string): Saved {
  return {
    jobId,
    step: "type",
    manualDraft: false,
    invoiceType: "general",
    invoiceNumber: "",
    clientName,
    address,
    numberNote: "",
    numberHint: "",
    existingWarning: "",
    dictation: "",
    photoOptions: [],
    primaryObjective: "",
    tasks: [{ label: "", text: "" }],
    narrativeBuffer: null,
    catalogueMode: false,
    cataloguePricing: null,
    recommendationOn: false,
    recommendation: "",
    notesMode: "remove",
    notesText: "",
    clauses: [],
    qaBox: "keep",
    missing: [],
    questions: [],
    amountLayout: "combined",
    labourLabel: "",
    keepCallout: true,
    variationDesc: "",
    scopeArea: "",
    depositObjective: "",
    conditions: [],
    suggestions: [],
    rounds: 0,
    docUrl: "",
    pdfUrl: "",
    notionUrl: "",
    createdMessage: "",
    templateCheck: "",
    isTest: false,
    amountSuggestion: "",
    modules: { ...invoiceModulesOff },
    priorInvoices: [],
    stageAmountsReady: true,
  };
}

function readSaved(jobId: string, business: Business, clientName: string, address: string, draftKey: string): Saved {
  const fresh = blank(jobId, clientName, address);
  try {
    const raw = sessionStorage.getItem(scopedInvoiceDraftKey(draftKey, business, jobId));
    if (!raw) return fresh; // Never assume the company of an unscoped legacy draft.
    const value = JSON.parse(raw) as Partial<Saved> & { business?: Business };
    if (!value || value.jobId?.replace(/-/g, "") !== jobId.replace(/-/g, "") || value.business !== business) return fresh;
    return {
      ...fresh,
      ...value,
      jobId,
      invoiceType: invoiceTypes.includes(value.invoiceType as InvoiceType) ? (value.invoiceType as InvoiceType) : "general",
      catalogueMode: value.catalogueMode===true,
      cataloguePricing: null, // Always review again on reopening a stored draft.
      narrativeBuffer: typeof value.narrativeBuffer === "string" ? value.narrativeBuffer.slice(0,12000) : null,
      tasks: Array.isArray(value.tasks) && value.tasks.length > 0 ? value.tasks.slice(0, 12) : fresh.tasks,
      notesMode: isNotesMode(value.notesMode) ? value.notesMode : "remove",
      qaBox: isQaChoice(value.qaBox) ? value.qaBox : "keep",
      amountLayout: isAmountLayout(value.amountLayout) ? value.amountLayout : "combined",
      conditions: Array.isArray(value.conditions) ? value.conditions.slice(0, 12) : [],
      suggestions: Array.isArray(value.suggestions) ? value.suggestions.filter((item) => typeof item === "string").slice(0, 8) : [],
      rounds: typeof value.rounds === "number" ? value.rounds : 0,
      clauses: Array.isArray(value.clauses) ? value.clauses.slice(0, 12) : [],
      missing: Array.isArray(value.missing) ? value.missing.slice(0, 12) : [],
      questions: Array.isArray(value.questions) ? value.questions.slice(0, 12) : [],
      priorInvoices: Array.isArray(value.priorInvoices) ? value.priorInvoices.filter((item) => typeof item === "string").slice(0, 12) : [],
      modules: {
        ...invoiceModulesOff,
        ...(value.modules && typeof value.modules === "object"
          ? Object.fromEntries(Object.keys(invoiceModulesOff).map((key) => [key, (value.modules as Record<string, unknown>)[key] === true]))
          : {}),
      },
      photoOptions: Array.isArray(value.photoOptions)
        ? value.photoOptions.flatMap((item) => {
            if (!item || typeof item !== "object") return [];
            const row = item as { label?: unknown; on?: unknown };
            return typeof row.label === "string" && row.label.trim() ? [{ label: row.label, on: row.on === true }] : [];
          }).slice(0, 24)
        : [],
    };
  } catch {
    return fresh;
  }
}

export function InvoiceWizard(props: Parameters<typeof InvoiceWizardForJob>[0]) {
  return <InvoiceWizardForJob key={scopedInvoiceDraftKey(props.draftKey ?? invoiceDraftKey, props.business, props.jobId)} {...props} />;
}

function InvoiceWizardForJob({
  business,
  jobId,
  clientName,
  address,
  pmEmail = "",
  testJob = false,
  liveInvoice = false,
  fresh = false,
  showFinal = false,
  draftKey = invoiceDraftKey,
  hideEmail = false,
  tone = "jobs",
  inWorkspace = false,
  onWorkspaceState,
  onBack,
  onDone,
  onEmailed,
  onCreated,
}: {
  business: Business;
  jobId: string;
  clientName: string;
  address: string;
  pmEmail?: string;
  testJob?: boolean;
  liveInvoice?: boolean;
  fresh?: boolean;
  showFinal?: boolean;
  draftKey?: string;
  hideEmail?: boolean;
  tone?: "jobs" | "desk";
  inWorkspace?: boolean;
  onWorkspaceState?: (state: InvoiceWorkspaceState) => void;
  onBack: () => void;
  onDone: () => void;
  onEmailed?: () => void;
  onCreated?: (created: { docId: string; docUrl: string; pdfUrl: string; invoiceNumber: string }) => void;
}) {
  const router = useRouter();
  const desk = tone === "desk";
  const textClass = desk ? "text-sm text-slate-900" : "text-base";
  const headingClass = desk ? "text-sm font-semibold text-slate-900" : "text-lg font-semibold";
  const labelClass = desk ? "flex flex-col gap-1 text-xs font-medium text-slate-500" : "flex flex-col gap-2 text-base";
  const inputClass = desk ? "min-h-11 w-full rounded-xl border border-slate-200 px-3 text-sm text-slate-900" : fieldClass;
  const checkClass = desk ? "flex items-center gap-2 text-sm text-slate-900" : "flex min-h-14 items-center gap-3 text-base";
  const linkClass = desk ? "w-fit text-sm font-semibold text-slate-900 underline" : "inline-flex min-h-11 w-fit items-center self-start text-base font-semibold underline";
  const choiceClass = (on: boolean, off = false) => choiceButtonClass(on, desk ? "desk" : "jobs", off);
  const [form, setForm] = useState<Saved>(() => (fresh ? blank(jobId, clientName, address) : readSaved(jobId, business, clientName, address, draftKey)));
  const [busy, setBusy] = useState("");
  const [fencePreview,setFencePreview]=useState(false);
  const [error, setError] = useState("");
  const [acceptedQuote, setAcceptedQuote] = useState<EmailQuote | null>(null);
  const [differences, setDifferences] = useState<{ label: string; quote: string; invoice: string }[]>([]);
  const pending = useRef(false);
  const native = testJob || liveInvoice;
  const unifiedNarrative = native && (form.invoiceType === "general" || form.invoiceType === "final");
  const narrativeDirty = form.narrativeBuffer !== null;
  const catalogueLive=process.env.NEXT_PUBLIC_ORO_SERVICE_LIBRARY_LIVE==="1"&&native&&form.invoiceType==="general";
  const usesCatalogue=catalogueLive&&form.catalogueMode;
  const narrativeText = form.narrativeBuffer ?? formatInvoiceNarrative(form);
  const [copyStatus,setCopyStatus]=useState("");
  const [previewPrice,setPreviewPrice]=useState<PriceSnapshot|null>(null);
  const narrativeRef=useRef<HTMLTextAreaElement>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [typeChoices, setTypeChoices] = useState<{ type: string; available: boolean; note: string }[]>([]);
  const patch = (next: Partial<Saved>) => {
    if (next.invoiceType !== undefined || next.catalogueMode !== undefined) setPreviewPrice(null);
    setForm((current) => ({ ...current, ...next }));
  };
  const workspaceDirty = form.step !== "ready" && (form.step !== "type" || Boolean(form.dictation.trim() || form.primaryObjective.trim() || form.tasks.some((task) => task.text.trim() || task.label.trim())));
  useEffect(() => {
    onWorkspaceState?.({ step: form.step, busy: Boolean(busy), dirty: workspaceDirty });
  }, [onWorkspaceState, form.step, busy, workspaceDirty]);


  useEffect(() => {
    try {
      sessionStorage.setItem(scopedInvoiceDraftKey(draftKey,business,jobId), JSON.stringify({ ...form, business }));
    } catch {
      // A blocked store must not stop the invoice.
    }
  }, [form, draftKey, business, jobId]);

  useEffect(() => {
    if (!native) return;
    let cancel = false;
    postJobs<{ types?: { type: string; available: boolean; note: string }[] }>("/jobs/api/invoice", {
      mode: "invoiceTemplates",
      business,
      jobId,
      title: clientName,
      address,
    }).then((result) => { if (!cancel) setTypeChoices(result.types ?? []); }).catch(() => undefined);
    return () => { cancel = true; };
  }, [address, business, clientName, jobId, native]);

  useEffect(() => {
    postJobs<{ accepted: boolean; quote: EmailQuote | null }>("/jobs/api/quote", { mode: "quoteCheck", business, jobId, title: clientName, address })
      .then((result) => { if (result.accepted && result.quote) setAcceptedQuote(result.quote); })
      .catch(() => undefined);
  }, [address, business, clientName, jobId]);

  useEffect(() => {
    if (!invoiceLeavePrompt({ step: form.step, docUrl: form.docUrl, dictation: form.dictation, primaryObjective: form.primaryObjective })) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [form.dictation, form.docUrl, form.primaryObjective, form.step]);

  function fail(reason: unknown) {
    if (reason instanceof JobsClientError && reason.status === 401) {
      router.push("/jobs/login");
      return;
    }
    setError(reason instanceof JobsClientError ? reason.message : "The server did not reply. Try again.");
  }

  async function loadContext() {
    if (pending.current) return;
    pending.current = true;
    setBusy("Opening the job");
    setError("");
    try {
      const context = await postJobs<ContextBody>("/jobs/api/invoice", { mode: "invoiceContext", business, type: form.invoiceType, jobId, title: clientName, address });
      const existing = context.existingInvoice?.number
        ? `An invoice is already on this job: ${context.existingInvoice.number}${context.existingInvoice.status ? ` (${context.existingInvoice.status})` : ""}.${context.reuseExistingPage ? " Generating again reuses that page." : ""}`
        : "";
      const handoff = readInvoiceHandoff(jobId, business);
      const carried = native
        ? [handoff?.notes, handoff?.issues].filter((item) => item && item.trim()).join("\n\n")
        : [handoff?.notes, handoff?.issues, context.photoNotes].filter((item) => item && item.trim()).join("\n\n");
      const options = native
        ? (context.photoOptions ?? []).filter((label) => label.trim()).slice(0, 24).map((label) => ({ label, on: false }))
        : [];
      patch({
        step: "context",
        invoiceNumber: invoiceNumberToShow(context.suggestedNumber, form.invoiceNumber, context.existingInvoice?.number ?? ""),
        clientName: context.customer?.name || form.clientName,
        address: context.property?.name || form.address,
        numberNote: context.numberNote,
        numberHint: context.numberHint ?? "",
        existingWarning: existing,
        dictation: form.dictation || carried,
        photoOptions: form.photoOptions.length > 0 ? form.photoOptions : options,
        priorInvoices: context.priorInvoices ?? [],
        stageAmountsReady: context.stageAmountsReady !== false,
      });
    } catch (reason) {
      fail(reason);
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  async function draft() {
    if (pending.current) return;
    const started = form.primaryObjective.trim() || form.tasks.some((task) => task.label.trim() || task.text.trim());
    if (started) {
      setError("This draft is already started. It was not replaced.");
      return;
    }
    pending.current = true;
    setBusy("Drafting the invoice");
    setError("");
    try {
      const handoff = readInvoiceHandoff(jobId, business);
      const result = await postJobs<DraftBody & { differences?: { label: string; quote: string; invoice: string }[]; amountSuggestion?: string }>("/jobs/api/invoice", {
        mode: "invoiceDraft",
        business,
        type: form.invoiceType,
        jobId,
        title: clientName,
        address,
        dictation: form.dictation,
        selectedPhotoNotes: native ? form.photoOptions.filter((item) => item.on).map((item) => item.label) : [],
        leaveNotes: handoff?.notes ?? "",
        leaveIssues: handoff?.issues ?? "",
        leaveOutcome: handoff?.outcome ?? "",
        ...(acceptedQuote && !form.primaryObjective ? { acceptedQuote } : {}),
      });
      setDifferences(result.differences ?? []);
      const draftBody = result.draft;
      patch({
        step: "edit",
        manualDraft: false,
        primaryObjective: draftBody.primaryObjective,
        tasks: draftBody.tasks.length > 0 ? draftBody.tasks : [{ label: "", text: "" }],
        recommendation: draftBody.recommendation,
        recommendationOn: false,
        notesMode: "remove",
        notesText: draftBody.notesText,
        clauses: draftBody.suggestedClauses,
        qaBox: draftBody.qaBox || "keep",
        missing: draftBody.missing,
        questions: draftBody.questions,
        amountLayout: draftBody.amountLayoutSuggestion || "combined",
        scopeArea: draftBody.scopeArea,
        depositObjective: draftBody.depositObjective,
        conditions: draftBody.conditions.map((text) => ({ text, on: true })),
        suggestions: result.suggestions ?? [],
        amountSuggestion: result.amountSuggestion || form.amountSuggestion,
      });
    } catch (reason) {
      fail(reason);
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  function enterManually() {
    if (pending.current) return;
    setError("");
    // Keep the original notes and any previously edited content, but require review.
    // This path is local only. It does not call the model or create a document.
    patch({ step: "edit", manualDraft: true });
  }

  function createPayload() {
    return {
      mode: "invoiceCreate" as const,
      business,
      type: form.invoiceType,
      jobId,
      title: clientName,
      address,
      invoiceNumber: form.invoiceNumber,
      primaryObjective: form.primaryObjective,
      tasks: form.tasks,
      recommendation: form.recommendationOn ? form.recommendation : "",
      notesMode: form.notesMode,
      notesText: form.notesText,
      qaBox: form.qaBox,
      amountLayout: form.amountLayout,
      labourLabel: form.amountLayout === "separate" ? form.labourLabel : "",
      ...(form.amountLayout === "callout" ? { keepCallout: form.keepCallout } : {}),
      variationDesc: form.variationDesc,
      scopeArea: form.invoiceType === "deposit" ? form.scopeArea : "",
      depositObjective: form.invoiceType === "deposit" ? form.depositObjective : "",
      conditions: form.invoiceType === "deposit" ? form.conditions.filter((item) => item.on).map((item) => item.text) : [],
      ...(usesCatalogue&&form.cataloguePricing?{cataloguePricing:form.cataloguePricing}:{}),
      ...(native ? {
        modules: { ...form.modules, recommendation: form.recommendationOn },
        selectedPhotoNotes: form.photoOptions.filter((item) => item.on).map((item) => item.label),
      } : {}),
    };
  }

  async function generate() {
    if (pending.current) return;
    if(narrativeDirty){setError("Apply the edited invoice wording before creating the draft.");return;}
    if(usesCatalogue&&!form.cataloguePricing){setError("Review the catalogue prices before creating the draft.");return;}
    if (form.manualDraft && !manualInvoiceContentReady(form)) {
      setError("Enter the reviewed work or scope before creating the invoice.");
      return;
    }
    if (!form.invoiceNumber.trim()) {
      setError("Enter the invoice number.");
      return;
    }
    pending.current = true;
    setBusy("Generating the Word document");
    setError("");
    const payload = createPayload();
    try {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const created = await postJobs<CreatedBody>("/jobs/api/invoice", payload);
        if (created.status === "pending") {
          setBusy("Still generating the document");
          await new Promise((resolve) => setTimeout(resolve, 2000));
          continue;
        }
        const docId = googleDocId(created.docUrl);
        let pdfUrl = "";
        let createdMessage = created.message;
        if (native && docId && !created.cataloguePricingCreated) {
          setBusy("Saving the PDF");
          const filed = await postJobs<{ message: string; pdfId?: string; pdfUrl?: string }>("/jobs/api/invoice", {
            mode: "invoiceRefresh",
            business,
            jobId,
            title: clientName,
            address,
            docId,
            number: created.invoiceNumber || form.invoiceNumber,
          }).catch(() => null);
          if (filed) {
            pdfUrl = quoteFileLink(filed.pdfId ?? "", filed.pdfUrl ?? "");
            createdMessage = `${created.message} ${filed.message}`.trim();
          }
        }
        patch({
          step: "ready",
          docUrl: created.docUrl,
          pdfUrl,
          notionUrl: created.notionUrl,
          createdMessage,
          templateCheck: created.templateCheck,
          isTest: created.isTest,
          invoiceNumber: created.invoiceNumber || form.invoiceNumber,
          amountSuggestion: created.amountSuggestion || form.amountSuggestion,
          stageAmountsReady: created.stageFilled === false ? false : form.stageAmountsReady,
        });
        onCreated?.({ docId, docUrl: created.docUrl, pdfUrl, invoiceNumber: created.invoiceNumber || form.invoiceNumber });
        return;
      }
      setError("The document is still generating. Tap Generate Word (Draft) again.");
    } catch (reason) {
      fail(reason);
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  async function revise(message: string) {
    if (pending.current) return;
    if(narrativeDirty){setError("Apply the edited invoice wording before revising.");return;}
    pending.current = true;
    setBusy("Rewriting");
    setError("");
    try {
      const result = await postJobs<{ draft: { primaryObjective: string; tasks: InvoiceTask[]; recommendation: string; notesText: string } }>("/jobs/api/invoice", {
        mode: "invoiceRevise",
        business,
        type: form.invoiceType,
        jobId,
        message,
        primaryObjective: form.primaryObjective,
        tasks: form.tasks,
        recommendation: form.recommendation,
        notesText: form.notesText,
      });
      patch({
        primaryObjective: result.draft.primaryObjective,
        tasks: result.draft.tasks.length > 0 ? result.draft.tasks : form.tasks,
        recommendation: result.draft.recommendation,
        notesText: result.draft.notesText,
        rounds: form.rounds + 1,
      });
    } catch (reason) {
      fail(reason);
    } finally {
      pending.current = false;
      setBusy("");
    }
  }

  function addClause(clause: string) {
    const notes = form.notesText.includes(clause) ? form.notesText : `${form.notesText}${form.notesText ? "\n" : ""}${clause}`;
    patch({ notesText: notes, notesMode: form.notesMode === "remove" ? "custom" : form.notesMode });
  }

  if (emailOpen && native && form.pdfUrl) {
    const completed = form.tasks.map((task) => [task.label, task.text].filter(Boolean).join(": ")).filter(Boolean).join("\n");
    return (
      <InvoiceEmailReview
        business={business}
        jobId={jobId}
        title={clientName}
        address={address}
        testJob={testJob}
        pmEmail={pmEmail}
        pmName={clientName}
        invoiceNumber={form.invoiceNumber}
        pdfUrl={form.pdfUrl}
        greetingName={clientName}
        invoiceType={form.invoiceType}
        tone={tone}
        prefill={{ completed, additional: form.tasks.find((task) => task.label.trim().toLowerCase() === "additional work")?.text ?? "" }}
        onSent={onEmailed}
        onBack={() => setEmailOpen(false)}
      />
    );
  }

  const hint = invoiceDictationHint(form.invoiceType);
  const back = (
    <button
      type="button"
      disabled={Boolean(busy)}
      className={desk ? "w-fit text-sm font-semibold text-slate-900 underline disabled:opacity-40" : "min-h-11 text-base font-semibold underline disabled:opacity-40"}
      onClick={() => {
        if(narrativeDirty){setError("Apply or discard the edited wording before going back.");return;}
        setError("");
        if (form.step === "type") onBack();
        else if (form.step === "context" || form.step === "dictate") patch({ step: form.step === "dictate" ? "context" : "type" });
        else if (form.step === "edit") patch({ step: "dictate" });
        else patch({ step: "edit" });
      }}
    >
      Back
    </button>
  );

  return (
    <InvoiceFrame desk={desk} inWorkspace={inWorkspace} back={back}>
      {busy ? (desk ? <p className="text-sm text-slate-500">{busy}</p> : <Spinner label={busy} />) : null}
      {error ? (desk ? <p className="text-sm text-slate-900">{error}</p> : <Alert>{error}</Alert>) : null}
      {form.step === "type" && !busy && fencePreview ? <FenceInvoicePreview jobId={jobId} clientName={clientName} address={address} onBack={()=>setFencePreview(false)}/> : null}
      {form.step === "type" && !busy && !fencePreview ? (
        <div className="flex flex-col gap-3">
          <p className={textClass}>What kind of invoice is this?</p>
          {(native ? nativeInvoiceTypeList(showFinal) : invoiceTypes).map((type) => {
            const choice = typeChoices.find((item) => item.type === type);
            const off = native && choice ? !choice.available : false;
            return (
              <div key={type} className="flex flex-col gap-1">
                <button
                  type="button"
                  disabled={off}
                  aria-pressed={form.invoiceType === type}
                  onClick={() => { if (!off) patch({ invoiceType: type }); }}
                  className={choiceClass(form.invoiceType === type, off)}
                >
                  {native ? nativeInvoiceChoiceLabel(type) : invoiceTypeLabel(type)}
                </button>
                {off && choice?.note ? <p className={textClass}>{choice.note}</p> : null}
              </div>
            );
          })}
          {business==="emoro"&&testJob&&process.env.NEXT_PUBLIC_ORO_FENCE_INVOICE_CANDIDATE==="1"?<button type="button" className={choiceClass(false)} onClick={()=>setFencePreview(true)}>Shared Fence Tax Invoice (TEST preview)</button>:null}
          <WizardButton desk={desk} type="button" onClick={loadContext} disabled={typeChoices.some((item) => item.type === form.invoiceType && !item.available)}>
            Continue
          </WizardButton>
        </div>
      ) : null}
      {form.step === "context" && !busy ? (
        <div className="flex flex-col gap-4">
          {form.existingWarning ? (desk ? <p className="text-sm text-slate-900">{form.existingWarning}</p> : <Alert>{form.existingWarning}</Alert>) : null}
          <label className={labelClass}>
            Invoice number
            <input value={form.invoiceNumber} onChange={(event) => patch({ invoiceNumber: event.target.value })} className={inputClass} />
          </label>
          {form.numberNote ? <p className={textClass}>{form.numberNote}</p> : null}
          {form.numberHint ? <p className={textClass}>{form.numberHint}</p> : null}
          <p>
            <span className={desk ? "text-xs font-medium text-slate-500" : "text-sm text-neutral-600"}>Client</span>
            <span className={desk ? "mt-0.5 block text-sm text-slate-900" : "mt-1 block text-lg"}>{form.clientName}</span>
          </p>
          <p>
            <span className={desk ? "text-xs font-medium text-slate-500" : "text-sm text-neutral-600"}>Address</span>
            <span className={desk ? "mt-0.5 block text-sm text-slate-900" : "mt-1 block text-lg"}>{form.address}</span>
          </p>
          <WizardButton desk={desk} type="button" onClick={() => patch({ step: "dictate" })}>
            Continue
          </WizardButton>
          {inWorkspace && unifiedNarrative ? <button type="button" className="hidden min-[1100px]:block min-h-11 rounded-xl border border-slate-300 text-sm font-semibold" onClick={enterManually}>Open document editor (manual)</button> : null}
        </div>
      ) : null}
      {form.step === "dictate" && !busy ? (
        <div className="flex flex-col gap-4">
          <p className={textClass}>{hint.english}</p>
          <p className={textClass}>{hint.chinese}</p>
          <p className={textClass}>{native ? "The job and leave notes are in the box. Photo notes stay out until you tick them." : "The job, leave notes, and photo notes are in the box. Add a short note of the work, or dictate it."}</p>
          {native && form.photoOptions.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className={desk ? "text-sm font-semibold text-slate-900" : "text-base font-semibold"}>Photo notes</p>
              {form.photoOptions.map((item, index) => (
                <label key={`${item.label}-${index}`} className={checkClass}>
                  <input
                    type="checkbox"
                    className="h-6 w-6 accent-black"
                    checked={item.on}
                    onChange={(event) => patch({ photoOptions: form.photoOptions.map((row, itemIndex) => (itemIndex === index ? { ...row, on: event.target.checked } : row)) })}
                  />
                  {item.label}
                </label>
              ))}
            </div>
          ) : null}
          <label className={labelClass}>
            Work done
            <textarea value={form.dictation} onChange={(event) => patch({ dictation: event.target.value })} rows={8} className={`${inputClass} min-h-48 py-3`} />
          </label>
          <PriceHintLine business={business} text={`${form.dictation} ${form.primaryObjective}`} />
          <DictateButton desk={desk} onText={(said) => setForm((current) => ({ ...current, dictation: appendDictation(current.dictation, said) }))} />
          <WizardButton desk={desk} type="button" onClick={enterManually}>
            Enter invoice details manually
          </WizardButton>
          <WizardButton desk={desk} type="button" variant="outline" onClick={draft}>
            Draft with AI (optional)
          </WizardButton>
        </div>
      ) : null}
      {form.step === "edit" && !busy ? (
        <DocumentWorkspace preview={<DocumentDraftPreview business={business} kind="Tax Invoice" address={form.address} customer={form.clientName} reference={form.invoiceNumber} wording={unifiedNarrative?narrativeText:formatInvoiceNarrative(form)} price={form.invoiceType==="general"?previewPrice:null} unapplied={narrativeDirty}/>}>
        <div className="flex flex-col gap-4">
          {form.manualDraft ? <p className={textClass}>Manual entry. Review the work and amounts before creating the draft.</p> : null}
          {form.manualDraft && form.dictation.trim() ? <details className="rounded-xl border border-neutral-200 p-3">
            <summary className="cursor-pointer font-semibold">Original work notes (reference only)</summary>
            <p className="mt-2 whitespace-pre-wrap text-sm">{form.dictation}</p>
          </details> : null}
          {form.amountSuggestion ? <p className={textClass}>Quoted {form.amountSuggestion}. Type the amounts in the Doc. They are not written for you.</p> : null}
          {differences.length > 0 ? (
            <section className={desk ? "text-sm text-slate-900" : "rounded-2xl border border-black p-3 text-sm"}>
              <p className="font-semibold">Different from the quote</p>
              {differences.map((row) => <p key={row.label} className="mt-1">{row.label}: quote {row.quote}, invoice {row.invoice}</p>)}
            </section>
          ) : null}
          {unifiedNarrative ? <section className="rounded-xl border border-slate-200 p-3 flex flex-col gap-3">
            <div>
              <h2 className="text-base font-semibold">Invoice wording</h2>
              <p className="text-sm text-slate-600">Write, copy or paste the three sections together. No amounts or identity information are copied from this box.</p>
            </div>
            <ReportDocumentImport business={business} jobId={jobId} kind="invoice" onUse={value=>{if(value.kind==="invoice"){setPreviewPrice(null);patch({narrativeBuffer:value.wording,cataloguePricing:null});setCopyStatus("Imported report wording; review and apply before creating.");}}}/>
            <textarea ref={narrativeRef} aria-label="Project scope, work completed and recommendations" className={`${inputClass} min-h-72 py-3 leading-relaxed`} rows={14} value={narrativeText} maxLength={12000} onChange={event=>{patch({narrativeBuffer:event.target.value});setCopyStatus("");}} />
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="rounded-lg border px-3 py-2 text-sm font-semibold" onClick={async()=>{try{await navigator.clipboard.writeText(narrativeText);setCopyStatus("Copied");}catch{narrativeRef.current?.focus();narrativeRef.current?.select();setCopyStatus("Selected. Copy using your keyboard.");}}}>Copy wording</button>
              <button type="button" className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40" disabled={!narrativeDirty} onClick={()=>{const result=parseInvoiceNarrative(narrativeText);if(!result.ok){setError(result.error);return;}patch({...result.value,narrativeBuffer:null});setError("");setCopyStatus("Wording applied");}}>Apply wording</button>
              {narrativeDirty?<button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={()=>{patch({narrativeBuffer:null});setError("");setCopyStatus("Unapplied changes discarded");}}>Discard unapplied edit</button>:null}
            </div>
            <p role="status" className="text-xs text-slate-600">{narrativeDirty?"Unapplied wording. Apply before generating.":copyStatus}</p>
            {form.recommendationOn && !form.recommendation.trim()?<p className="text-sm text-slate-600">No recommendation entered.</p>:null}
          </section> : null}
          {!unifiedNarrative || !narrativeDirty ? <details open={!unifiedNarrative} className={unifiedNarrative?"rounded-xl border border-slate-200 p-3":""}>
          <summary className={unifiedNarrative?"cursor-pointer text-sm font-semibold":"sr-only"}>Detailed wording fields</summary>
          <div className="flex flex-col gap-3">
          <label className={labelClass}>
            Primary objective
            <textarea value={form.primaryObjective} onChange={(event) => patch({ primaryObjective: event.target.value })} rows={3} className={`${inputClass} py-3`} />
          </label>
          <div className="flex flex-col gap-3">
            <p className={headingClass}>Tasks</p>
            {form.tasks.map((task, index) => (
              <div key={index} className={desk ? "flex flex-col gap-2" : "flex flex-col gap-2 rounded-2xl border border-black p-3"}>
                <input value={task.label} onChange={(event) => patch({ tasks: form.tasks.map((row, item) => (item === index ? { ...row, label: event.target.value } : row)) })} placeholder="Label" className={inputClass} />
                <textarea value={task.text} onChange={(event) => patch({ tasks: form.tasks.map((row, item) => (item === index ? { ...row, text: event.target.value } : row)) })} rows={3} className={`${inputClass} py-3`} />
                <button type="button" className={desk ? "w-fit text-sm font-semibold text-slate-900 underline" : "min-h-11 self-start text-base font-semibold underline"} onClick={() => patch({ tasks: form.tasks.length === 1 ? [{ label: "", text: "" }] : form.tasks.filter((_, item) => item !== index) })}>
                  Remove
                </button>
              </div>
            ))}
            <button type="button" className={desk ? "w-fit text-sm font-semibold text-slate-900 underline" : "min-h-14 rounded-2xl border border-black text-lg font-semibold"} onClick={() => patch({ tasks: [...form.tasks, { label: "", text: "" }] })}>
              Add task
            </button>
          </div>
          <label className={checkClass}>
            <input type="checkbox" className="h-6 w-6 accent-black" checked={form.recommendationOn} onChange={(event) => patch({ recommendationOn: event.target.checked })} />
            Include recommendation
          </label>
          {form.recommendationOn ? (
            <textarea value={form.recommendation} onChange={(event) => patch({ recommendation: event.target.value })} rows={3} className={`${inputClass} py-3`} />
          ) : null}
          </div></details>:null}
          {native ? null : <label className={labelClass}>
            Notes
            <select value={form.notesMode} onChange={(event) => patch({ notesMode: event.target.value as NotesMode })} className={inputClass}>
              <option value="remove">Remove</option>
              <option value="custom">Custom</option>
              <option value="append">Append</option>
              <option value="keep">Keep</option>
            </select>
          </label>}
          {form.suggestions.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className={headingClass}>Suggested additions</p>
              {form.suggestions.map((item) => (
                <button key={item} type="button" className={desk ? "w-fit text-left text-sm font-semibold text-slate-900 underline" : "min-h-11 rounded-2xl border border-black px-3 text-left text-base"} onClick={() => addClause(item)}>
                  {item}
                </button>
              ))}
            </div>
          ) : null}
          {form.clauses.length > 0 ? (
            <div className="flex flex-col gap-2">
              {form.clauses.map((clause) => (
                <button key={clause} type="button" className={desk ? "w-fit text-left text-sm font-semibold text-slate-900 underline" : "min-h-11 rounded-2xl border border-black px-3 text-left text-base"} onClick={() => addClause(clause)}>
                  {clause}
                </button>
              ))}
            </div>
          ) : null}
          {native ? null : <textarea value={form.notesText} onChange={(event) => patch({ notesText: event.target.value })} rows={3} className={`${inputClass} py-3`} />}
          {native ? null : <SnippetPicker business={business} tone={tone} onInsert={(text) => addClause(text)} />}
          {native ? null : <label className={labelClass}>
            QA box
            <select value={form.qaBox} onChange={(event) => patch({ qaBox: event.target.value as QaChoice })} className={inputClass}>
              <option value="keep">Keep</option>
              <option value="remove">Remove</option>
            </select>
          </label>}
          {form.missing.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className={headingClass}>Might be missing</p>
              {form.missing.map((item) => (
                <button key={item} type="button" className={desk ? "w-fit text-left text-sm font-semibold text-slate-900 underline" : "min-h-11 rounded-2xl border border-black px-3 text-left text-base"} onClick={() => addClause(item)}>
                  {item}
                </button>
              ))}
            </div>
          ) : null}
          {form.questions.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className={headingClass}>Questions</p>
              {form.questions.map((item) => (
                <button key={item} type="button" className={desk ? "w-fit text-left text-sm font-semibold text-slate-900 underline" : "min-h-11 rounded-2xl border border-black px-3 text-left text-base"} onClick={() => addClause(item)}>
                  {item}
                </button>
              ))}
            </div>
          ) : null}
          <PriceHintLine business={business} text={`${form.primaryObjective} ${form.tasks.map((task) => `${task.label} ${task.text}`).join(" ")} ${form.dictation}`} />
          {catalogueLive?<label className={checkClass}><input type="checkbox" className="h-6 w-6 accent-black" checked={form.catalogueMode} onChange={e=>patch({catalogueMode:e.target.checked,cataloguePricing:null})}/>Use reviewed service-library pricing</label>:null}
          {native&&form.invoiceType==="general"&&(!catalogueLive||usesCatalogue)?<ServicePricingWorkflow business={business} jobId={jobId} documentKind="general_invoice" onVerified={usesCatalogue?value=>patch({cataloguePricing:value}):undefined} onInvalidate={()=>patch({cataloguePricing:null})} onSnapshot={setPreviewPrice}/>:null}
          {!usesCatalogue?<><div className="flex flex-col gap-2">
            <p className={textClass}>Amount layout. Amounts are filled in the document, not here.</p>
            {amountLayouts.map((layout) => (
              <button key={layout} type="button" aria-pressed={form.amountLayout === layout} onClick={() => patch({ amountLayout: layout })} className={choiceClass(form.amountLayout === layout)}>
                {amountLayoutLabel(layout)}
              </button>
            ))}
          </div>
          {form.amountLayout === "separate" ? (
            <label className={labelClass}>
              Labour label
              <input value={form.labourLabel} onChange={(event) => patch({ labourLabel: event.target.value })} className={inputClass} />
            </label>
          ) : null}
          {form.amountLayout === "callout" ? (
            <label className={checkClass}>
              <input type="checkbox" className="h-6 w-6 accent-black" checked={form.keepCallout} onChange={(event) => patch({ keepCallout: event.target.checked })} />
              Keep the callout
            </label>
          ) : null}
          </>:null}
          <label className={labelClass}>
            Variation reason (optional)
            <textarea value={form.variationDesc} onChange={(event) => patch({ variationDesc: event.target.value })} rows={2} className={`${inputClass} py-3`} />
          </label>
          {form.invoiceType === "deposit" ? (
            <div className="flex flex-col gap-3">
              <label className={labelClass}>
                Scope area
                <input value={form.scopeArea} onChange={(event) => patch({ scopeArea: event.target.value })} className={inputClass} />
              </label>
              <label className={labelClass}>
                Deposit objective
                <textarea value={form.depositObjective} onChange={(event) => patch({ depositObjective: event.target.value })} rows={2} className={`${inputClass} py-3`} />
              </label>
              {form.conditions.map((item, index) => (
                <label key={`${item.text}-${index}`} className={checkClass}>
                  <input
                    type="checkbox"
                    className="h-6 w-6 accent-black"
                    checked={item.on}
                    onChange={(event) => patch({ conditions: form.conditions.map((row, itemIndex) => (itemIndex === index ? { ...row, on: event.target.checked } : row)) })}
                  />
                  {item.text}
                </label>
              ))}
            </div>
          ) : null}
          <ReviseBox busy={busy !== "" || narrativeDirty} rounds={form.rounds} tone={tone} onRevise={(message) => void revise(message)} />
          {form.invoiceType === "final" && form.priorInvoices.length > 0 ? (
            <div className="flex flex-col gap-1">
              <p className={desk ? "text-sm font-semibold text-slate-900" : "text-base font-semibold"}>Earlier invoices on this job</p>
              {form.priorInvoices.map((item) => <p key={item} className={textClass}>{item}</p>)}
              <p className={textClass}>These are a hint only. They are not written into the Doc.</p>
            </div>
          ) : null}
          {native ? (
            <div className="flex flex-col gap-2">
              <p className={desk ? "text-sm font-semibold text-slate-900" : "text-base font-semibold"}>Keep in the Doc</p>
              <p className={textClass}>{invoiceKeptNote(form.invoiceType)}</p>
              {(form.invoiceType === "stage1" || form.invoiceType === "stage2") && !form.stageAmountsReady ? <ActionHint id="stageAmounts" /> : null}
              {optionalModulesFor(form.invoiceType).filter(key=>!usesCatalogue||!["materials","callout","variation","deduction"].includes(key)).map((key) => {
                const label = key === "materials" ? "Materials row" : key === "callout" ? "Call-out Fee row" : key === "variation" ? "Other / Variation row" : key === "deduction" ? "Call-out deduction row" : key === "qa" ? "QA box" : key === "notesTerms" ? "NOTES terms" : key === "investigative" ? "Investigative Repairs" : "Custom note";
                return (
                <label key={key} className={checkClass}>
                  <input type="checkbox" className="h-6 w-6 accent-black" checked={form.modules[key]} onChange={(event) => patch({ modules: { ...form.modules, [key]: event.target.checked } })} />
                  {label}
                </label>
                );
              })}
              {form.modules.customNote ? <textarea value={form.notesText} onChange={(event) => patch({ notesText: event.target.value })} rows={3} className={`${inputClass} py-3`} placeholder="Custom note" /> : null}
              {form.modules.customNote || form.modules.notesTerms ? <SnippetPicker business={business} tone={tone} onInsert={(text) => addClause(text)} /> : null}
              {form.photoOptions.map((item, index) => (
                <label key={`${item.label}-${index}`} className={checkClass}>
                  <input type="checkbox" className="h-6 w-6 accent-black" checked={item.on} onChange={(event) => patch({ photoOptions: form.photoOptions.map((row, itemIndex) => (itemIndex === index ? { ...row, on: event.target.checked } : row)) })} />
                  {item.label}
                </label>
              ))}
            </div>
          ) : null}
          <WizardButton desk={desk} type="button" onClick={generate} disabled={busy !== "" || narrativeDirty || (usesCatalogue&&!form.cataloguePricing)}>
            Create
          </WizardButton>
        </div>
        </DocumentWorkspace>
      ) : null}
      {form.step === "ready" && !busy ? (
        <DocumentWorkspace preview={<DocumentFileReview pdfHref={form.pdfUrl} sourceHref={googleDocId(form.docUrl)?`https://docs.google.com/document/d/${googleDocId(form.docUrl)}`:undefined}/>}>
        <div className="flex flex-col gap-4">
          <p className={headingClass}>{form.createdMessage || "Word draft is ready."}</p>
          {form.isTest ? <p className={textClass}>Test document.</p> : null}
          {form.templateCheck ? <p className={textClass}>{form.templateCheck}</p> : null}
          {form.amountSuggestion ? <p className={textClass}>Quoted {form.amountSuggestion}. Type the amounts in the Doc.</p> : null}
          {(form.invoiceType === "stage1" || form.invoiceType === "stage2") && !form.stageAmountsReady ? <ActionHint id="stageAmounts" /> : null}
          {form.isTest && !googleDocId(form.docUrl) ? <p className={textClass}>Choose a type and Create. That copies the template.</p> : null}
          {googleDocId(form.docUrl) ? <a href={`https://docs.google.com/document/d/${googleDocId(form.docUrl)}`} className={linkClass} target="_blank" rel="noopener noreferrer">Edit doc</a> : null}
          {form.pdfUrl ? <a key={form.pdfUrl} href={form.pdfUrl} className={linkClass} target="_blank" rel="noopener noreferrer">PDF</a> : null}
          {form.pdfUrl && !hideEmail ? <><WizardButton desk={desk} type="button" variant="outline" onClick={() => setEmailOpen(true)}>Prepare email</WizardButton><ActionHint id="invoicePrepare" /></> : null}
          {form.notionUrl ? (
            desk ? <a href={form.notionUrl} target="_blank" rel="noopener noreferrer" className={linkClass}>Open in Notion</a> : <JobsLink href={form.notionUrl} variant="outline">Open in Notion</JobsLink>
          ) : null}
          <WizardButton desk={desk} type="button" variant="text" onClick={onDone}>
            Done
          </WizardButton>
        </div>
        </DocumentWorkspace>
      ) : null}
    </InvoiceFrame>
  );
}

function InvoiceFrame({ desk, inWorkspace, back, children }: { desk: boolean; inWorkspace: boolean; back: ReactNode; children: ReactNode }) {
  if (inWorkspace) return <div className="flex flex-col gap-4">{back}{children}</div>;
  if (desk) return <div className="flex flex-col gap-3 text-sm text-slate-900">{back}{children}</div>;
  return <Screen title="Tax invoice" back={back}>{children}</Screen>;
}
