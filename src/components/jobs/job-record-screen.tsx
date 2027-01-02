"use client";

import {WorkflowVisitPanel} from "./workflow-visit-panel";
import {ManualProviderPanel,type ManualProviderSelection} from "./manual-provider-panel";
import {HistoricalFinancialPanel} from "./historical-financial-panel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { withExclusiveAction } from "@/lib/jobs-app/action-gate";
import {FormalArchiveLinks} from "@/components/jobs/formal-archive-links";
import { InvoiceEmailReview } from "@/components/jobs/invoice-email";
import { invoiceSentPhrase } from "@/lib/platform/billing/invoice-mail";
import { invoicePaidPhrase } from "@/lib/platform/billing/invoice-paid";
import { melbourneIssueDate } from "@/lib/platform/billing/invoice-copy";
import { overdueLabel } from "@/lib/platform/billing/invoice-reminder";
import { InvoiceWizard } from "@/components/jobs/invoice-wizard";
import { contactDisplay, contactSaveLine } from "@/lib/jobs-app/contact-save";
import type { JobContact, JobRecord } from "@/lib/jobs-app/job-record";
import { guidedNext, nextNeighbourProgress, contactRoleTitle, contactRoles, type ContactRole } from "@/lib/jobs-app/contact-groups";
import type { TemporarySuggestion } from "@/lib/jobs-app/temporary-contact";
import { TemporaryBadge } from "@/components/jobs/temporary-badge";
import { jobHasInstalment, listPlaceholder } from "@/lib/jobs-app/invoice";
import { isDepartStyleTestJob } from "@/lib/jobs-app/depart-test-job";
import { quotingStatus, showsQuotePdfCheck } from "@/lib/platform/billing/quote-flow";
import { quoteDecisionMark } from "@/lib/platform/drive/quote-decision-mark";
import { mapsHref } from "@/lib/jobs-app/address";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { ErrorBanner, redBorder } from "@/components/jobs/field-error";
import { ActionHint } from "@/components/jobs/action-hint";
import { keyEmailConfirmText, keyEmailForceText, keyEmailLabel, neighbourEmailConfirmText, neighbourEmailLabel } from "@/lib/job-action-hints";
import { keyMailShownTo } from "@/lib/platform/job-mail/letters";
import { NextStepCard } from "@/components/jobs/next-step-card";
import { StepsBoard } from "@/components/jobs/steps-board";
import { JobWorkspaceNav } from "@/components/jobs/job-workspace-nav";
import { WorkspaceFrame } from "@/components/jobs/desk-nav";
import { jobWorkspaceBack, jobWorkspaceInitialSection, type JobWorkspaceSection } from "@/lib/jobs-app/job-workspace-route";
import { CallReturnPrompt, writeCallPending } from "@/components/jobs/step-trigger";
import { FieldStepChecklist } from "@/components/jobs/field-step-checklist";
import { StatusCatchUp } from "@/components/jobs/status-catch-up";
import { BackLink, JobsButton, Screen, Spinner, dateTimeFieldClass, fieldClass } from "@/components/jobs/ui";
import { firstContactChooserHref } from "@/lib/jobs-app/skip-continue";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";
import { contactBookingAction, contactReviewBeforeBooking, contactReviewLabel, usableContactEmail, usableContactPhone } from "@/lib/jobs-app/contact-review";
import { PhoneValue } from "@/components/jobs/phone-value";
import { MutedValue, TenantMuteControls } from "@/components/jobs/tenant-mute";
import { wrongEmailLabel, wrongPhoneLabel } from "@/lib/intro-chip";
import { jobNextView, jobStepLinks, type InvoiceProgress, type QuoteProgress } from "@/lib/jobs-app/next-step";
import {invoiceProgress,quoteProgress} from "@/lib/jobs-app/financial-progress";
import { quoteWorkspaceHref } from "@/lib/jobs-app/quote-draft-text";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";
import { actionHint, deskBusyLabel, deskConfirmAsk, deskConfirmNo, deskConfirmYes } from "@/lib/job-action-hints";
import { statusDisplayLabel } from "@/lib/jobs-app/status-display";
import type { JobFamily } from "@/lib/platform/jobs/job-link";

const groups: { role: ContactRole; title: string }[] = [
  { role: "other", title: "Temporary contact" },
  { role: "tenant", title: "Tenants" },
  { role: "owner", title: "Owner" },
  { role: "neighbour", title: "Neighbours" },
];

type ListedInvoice = {
  id: string;
  invoiceNumber: string;
  docId: string;
  docUrl: string;
  pdfUrl: string;
  amountEx: string;
  amountInc: string;
  dueDate: string;
  issueDate?: string;
  sent?: boolean;
  sentAt?: string;
  paidAt?: string;
  invoiceType?: string;
  reminderSentAt?: string;
  status?: string;
  documentStatus?: string;
  paymentStatus?: string;
};

type ListedQuote = {
  formalPdfVersions?:{id:string;status:string;publishedAt:string;pdfPath:string}[];
  pageId: string;
  quoteId: string;
  docId: string;
  docUrl: string;
  status: string;
  decisionStatus?: string;
  source?: string;
  description?: string;
  amountEx?: string;
  amountInc?: string;
  emailText?: string;
  pdfUrl?: string;
};

export function JobRecordScreen({ id, business, manualCalendar }: { id: string; business: Business;manualCalendar?:ManualProviderSelection }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const invoiceAsked = searchParams.get("invoice") === "1";
  const origin = searchParams.get("from");
  const backHref = jobWorkspaceBack(origin, business);
  const initialWorkspace = jobWorkspaceInitialSection(origin);
  const [workspace, setWorkspace] = useState<JobWorkspaceSection>(initialWorkspace);
  const [job, setJob] = useState<JobRecord | null>(null);
  const [reportFieldDraftEnabled,setReportFieldDraftEnabled]=useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [role, setRole] = useState<ContactRole>("tenant");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [relation, setRelation] = useState("");
  const [suggestions, setSuggestions] = useState<TemporarySuggestion[]>([]);
  const [pickup, setPickup] = useState("");
  const [nativeKey, setNativeKey] = useState(false);
  const [nativeNeighbour, setNativeNeighbour] = useState(false);
  const [confirmKey, setConfirmKey] = useState(false);
  const [forceKey, setForceKey] = useState(false);
  const [neighbourId, setNeighbourId] = useState("");
  const [neighbourSummary, setNeighbourSummary] = useState("");
  const [neighbourDate, setNeighbourDate] = useState("");
  const [neighbourImpact, setNeighbourImpact] = useState("");
  const [confirmNeighbour, setConfirmNeighbour] = useState(false);
  const [busy, setBusy] = useState("");
  const jobActionLock = useRef(false);
  const quoteActionLock = useRef(false);
  const [quoteBusy, setQuoteBusy] = useState("");
  const [failed, setFailed] = useState("");
  const [quotes, setQuotes] = useState<ListedQuote[]>([]);
  const [financialReview,setFinancialReview]=useState(false);
  const [financialError,setFinancialError]=useState("");
  const [invoices, setInvoices] = useState<ListedInvoice[]>([]);
  const [invoicesLoaded, setInvoicesLoaded] = useState(false);
  const [invoiceLive, setInvoiceLive] = useState(false);
  const [quotesLoaded, setQuotesLoaded] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [invoiceKey, setInvoiceKey] = useState(0);
  const [emailFor, setEmailFor] = useState("");
  const [bookingAllowed, setBookingAllowed] = useState(false);
  const [quoteFirst, setQuoteFirst] = useState(false);
  const [family, setFamily] = useState<JobFamily | null>(null);
  const [quoteQuery, setQuoteQuery] = useState("");
  const [quoteVariation, setQuoteVariation] = useState(false);
  const [variationAsk, setVariationAsk] = useState("");
  const [quoteDecision, setQuoteDecision] = useState(false);
  const invoiceWasOpen = useRef(false);
  const jobRef = useRef(job);
  jobRef.current = job;

  const financialRequest = useRef(0);
  const refreshInvoices = useCallback((loaded: JobRecord) => {
    const request = ++financialRequest.current;
    setInvoicesLoaded(false);
    setQuotesLoaded(false);
    const test = isDepartStyleTestJob({ title: loaded.title, address: loaded.address, phones: loaded.contacts.map((contact) => contact.phone) });
    const invoicesRequest = postJobs<{ invoices?: ListedInvoice[]; live?: boolean; reviewRequired?:boolean }>("/jobs/api/invoice", {
      mode: "invoiceList",
      business,
      jobId: id,
      title: loaded.title,
      address: loaded.address,
      phones: loaded.contacts.map((contact) => contact.phone),
    }).catch(() => null);
    const quotesRequest = postJobs<{ quotes?: ListedQuote[]; driveConnected?: boolean; decision?: boolean; variation?: boolean; reviewRequired?:boolean }>("/jobs/api/quote", {
      mode: "quoteList",
      business,
      jobId: id,
      title: loaded.title,
      address: loaded.address,
      phones: loaded.contacts.map((contact) => contact.phone),
    }).then((listed) => listed).catch(() => null);
    void Promise.all([invoicesRequest, quotesRequest]).then(([invoiceList, quoteList]) => {
      if(request!==financialRequest.current)return;
      setInvoiceLive(invoiceList?.live===true);
      setFinancialReview(invoiceList?.reviewRequired===true||quoteList?.reviewRequired===true);
      setFinancialError(!invoiceList||!quoteList?"The financial records could not be verified. No data was changed.":Boolean(quoteList.reviewRequired)!==Boolean(invoiceList.reviewRequired)?"Financial ownership changed during loading. Please reload before acting.":"");
      setInvoices(invoiceList?.invoices??[]);
      setInvoicesLoaded(true);
      if (quoteList) {
        setQuotes(quoteList.quotes ?? []);
        setQuoteVariation(quoteList.variation === true);
        setQuoteDecision(quoteList.decision === true);
      }
      setQuotesLoaded(true);
    });
  }, [business, id]);

  async function load(): Promise<JobRecord | null> {
    const data = await postJobs<{ job: JobRecord; bookingAllowed?: boolean; quoteFirst?: boolean; family?: JobFamily; nativeKeyEmail?: boolean; nativeNeighbourEmail?: boolean; reportFieldDraftEnabled?:boolean }>("/jobs/api/job", { action: "load", business, jobId: id });
    setJob(data.job);
    setBookingAllowed(data.bookingAllowed === true);
    setQuoteFirst(data.quoteFirst === true);
    setFamily(data.family ?? null);
    setNativeKey(data.nativeKeyEmail === true);
    setReportFieldDraftEnabled(data.reportFieldDraftEnabled===true);
    setNativeNeighbour(data.nativeNeighbourEmail === true);
    setPickup(data.job.keyPickupDate.slice(0, 10));
    setNeighbourSummary(withoutScreenshotNote(data.job.description));
    setNeighbourDate(data.job.scheduled.slice(0, 10));
    const neighbour = data.job.contacts.find((contact) => contact.role === "neighbour" && contact.email);
    setNeighbourId(neighbour?.pageId ?? "");
    return data.job;
  }

  useEffect(() => {
    let cancel = false;
    postJobs<{ suggestions?: TemporarySuggestion[] }>("/jobs/api/job", { action: "temporarySuggestions", business, jobId: id })
      .then((loaded) => { if (!cancel) setSuggestions(loaded.suggestions ?? []); })
      .catch(() => { if (!cancel) setSuggestions([]); });
    return () => { cancel = true; };
  }, [business, id]);

  useEffect(() => {
    let cancel = false;
    setWorkspace(initialWorkspace);
    setInvoicesLoaded(false);
    setQuotesLoaded(false);
    load()
      .then((loaded) => {
        if (!loaded || cancel) return;
        refreshInvoices(loaded);
      })
      .catch((reason: unknown) => { if (!cancel) setError(reason instanceof JobsClientError ? reason.message : "That job could not be read."); });
    return () => { cancel = true; };
  }, [business, id, refreshInvoices, initialWorkspace]);

  useEffect(() => {
    if (!invoiceAsked || invoiceWasOpen.current || !job||!quotesLoaded||!invoicesLoaded||financialReview||financialError) return;
    const ready = invoiceLive || isDepartStyleTestJob({ title: job.title, address: job.address, phones: job.contacts.map((contact) => contact.phone) });
    if (!ready) return;
    invoiceWasOpen.current = true;
    setInvoiceOpen(true);
  }, [invoiceAsked, invoiceLive, job,quotesLoaded,invoicesLoaded,financialReview,financialError]);

  useEffect(() => {
    if (invoiceOpen) {
      invoiceWasOpen.current = true;
      return;
    }
    const current = jobRef.current;
    if (!invoiceWasOpen.current || !current) return;
    invoiceWasOpen.current = false;
    router.refresh();
    refreshInvoices(current);
  }, [invoiceOpen, refreshInvoices, router]);

  useEffect(() => {
    const refresh = () => {
      const current = jobRef.current;
      if (!current || document.visibilityState === "hidden") return;
      refreshInvoices(current);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshInvoices]);

  async function run(action: string, extra: Record<string, unknown>, label: string): Promise<boolean> {
    let saved = false;
    await withExclusiveAction(jobActionLock, async () => {
      setBusy(label);
      setError("");
      setFailed("");
      setNote("");
      try {
        const result = await postJobs<{ skipped?: boolean | string; sync?: string; message?: string }>("/jobs/api/job", { action, business, jobId: id, ...extra });
        if (action === "keyEmail" || action === "neighbourEmail") setNote(result.message || "Done.");
        else if (result.skipped || result.sync === "skipped") setNote("Saved here. External sync was skipped.");
        else if (action === "add") setNote("Contact saved.");
        else setNote(result.message || "Saved.");
        saved = true;
        try { await load(); }
        catch { setError("Saved, but the job could not refresh. Reopen the job to verify before another change."); }
      } catch (reason) {
        setError(reason instanceof JobsClientError ? reason.message : "The server did not reply. Verify before retrying.");
        setFailed(action);
      } finally {
        setBusy("");
      }
    });
    return saved;
  }

  async function updateQuote(quote: ListedQuote, payload: Record<string, unknown>, fallbackError: string, fallbackStatus?: string) {
    await withExclusiveAction(quoteActionLock, async () => {
      setQuoteBusy(quote.pageId);
      setError("");
      setNote("");
      try {
        const result = await postJobs<{ message?: string; status?: string }>("/jobs/api/quote", { business, jobId: id, ...payload });
        setNote(result.message || "Saved.");
        const status = result.status || fallbackStatus;
        if (status) setQuotes((current) => current.map((item) => item.pageId === quote.pageId ? { ...item, status } : item));
      } catch (reason) {
        setError(reason instanceof JobsClientError ? reason.message : fallbackError);
      } finally {
        setQuoteBusy("");
      }
    });
  }

  if (!job && !error) return <Screen title="Job"><Spinner label="Opening" /></Screen>;
  if (!job) return <Screen title="Job" back={<BackLink href={backHref} />}><ErrorBanner message={error || "That job could not be read."} /></Screen>;

  const testInvoice = isDepartStyleTestJob({ title: job.title, address: job.address, phones: job.contacts.map((contact) => contact.phone) });
  const emailInvoice = emailFor ? invoices.find((invoice) => invoice.id === emailFor) : undefined;
  if (emailInvoice && testInvoice && !invoiceOpen) {
    const tenant = job.contacts.find((contact) => contact.role === "tenant")?.name || job.customer || job.title;
    return (
      <InvoiceEmailReview
        business={business}
        jobId={id}
        title={job.title}
        address={job.address || job.title}
        testJob
        invoiceNumber={emailInvoice.invoiceNumber}
        pdfUrl={emailInvoice.pdfUrl}
        greetingName={testInvoice ? tenant : job.customer || tenant}
        invoiceType={emailInvoice.invoiceType ?? ""}
        pmEmail={job.pmEmail}
        pmName={job.customer}
        alreadySent={emailInvoice.sent === true}
        sentAt={emailInvoice.sentAt ?? ""}
        onSent={() => refreshInvoices(job)}
        onBack={() => { setEmailFor(""); refreshInvoices(job); }}
      />
    );
  }

  if (invoiceOpen && (testInvoice || invoiceLive) && invoicesLoaded && quotesLoaded && !financialReview && !financialError) {
    return (
      <InvoiceWizard
        key={invoiceKey}
        business={business}
        jobId={id}
        clientName={job.customer || job.title}
        address={job.address || job.title}
        pmEmail={job.pmEmail}
        testJob={testInvoice}
        liveInvoice={invoiceLive && !testInvoice}
        showFinal={jobHasInstalment(invoices.map((invoice) => invoice.invoiceType ?? ""))}
        hideEmail
        fresh
        onBack={() => setInvoiceOpen(false)}
        onDone={() => setInvoiceOpen(false)}
        onEmailed={() => refreshInvoices(job)}
      />
    );
  }

  const guide = guidedNext(job.status, job.vacant);
  const vacantAccess = job.vacant || family?.access === "vacant";
  const nextNeighbour = nextNeighbourProgress(job.neighbour);
  const scope = withoutScreenshotNote(job.description);
  const tenantContacts = job.contacts.filter((contact) => contact.role === "tenant");
  const smsHref = tenantSmsHref(job, business, vacantAccess);
  const financialVerified=invoicesLoaded&&quotesLoaded&&!financialReview&&!financialError;
  const currentQuoteProgress:QuoteProgress=financialVerified?quoteProgress(job.status,quotes):"review";
  const currentInvoiceProgress:InvoiceProgress=financialVerified?invoiceProgress(invoices):"review";
  const nextView = jobNextView(stepFacts(job, {
    bookingAllowed,
    quoteFirst,
    quoteState: currentQuoteProgress,
    invoiceState: currentInvoiceProgress,
    invoiceReady: (testInvoice || invoiceLive)&&financialVerified,
    smsHref,
    vacant: vacantAccess,
    neighbour: family?.neighbour === true,
  }), jobStepLinks({ jobId: id, business, smsHref, bookingAllowed, native: job.native === true, notionPageId: job.notionPageId }));
  const reviewContact = contactBookingAction(nextView.action?.id) && contactReviewBeforeBooking({
    ...job, vacant: vacantAccess,
    hasPhone: tenantContacts.some(usableContactPhone),
    hasEmail: tenantContacts.some(usableContactEmail),
  });

  return (
    <WorkspaceFrame current="jobs">
    <Screen title="Work order" compact wide back={<BackLink href={backHref} />}>
      <header className="flex min-w-0 flex-col gap-2 border-b border-neutral-200 pb-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <p className="font-semibold text-neutral-700">{businessLabel(business)}</p>
          <span className="rounded-full bg-neutral-100 px-2.5 py-1 font-medium">{job.operationalWorkflow?nextView.stage:statusDisplayLabel(job.status) || "Needs review"}</span>
          {job.vacant || family?.access === "vacant" ? <span className="font-semibold">Vacant</span> : null}
        </div>
        <h2 className="break-words text-xl font-semibold tracking-tight min-[1100px]:text-2xl">{job.address || job.title}</h2>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-neutral-700">
          {job.address ? <a href={mapsHref(job.address)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold underline">Directions</a> : null}
          {!job.operationalWorkflow&&job.scheduled ? <span>Appointment · {job.scheduled.slice(0, 10)}</span> : null}
          {job.customer ? <span className="break-words">{job.customer}</span> : null}
        </div>
        {family?.parent || (family && family.children.length > 0) ? (
          <details className="text-sm">
            <summary className="min-h-11 cursor-pointer font-semibold leading-[2.75rem]">Related work orders</summary>
            {family?.parent ? <a className="inline-flex min-h-11 items-center font-semibold underline" href={`/jobs/job/${family.parent.jobId}?business=${business}`} target="_blank" rel="noopener noreferrer">Parent · {family.parent.stage || family.parent.address || "Open"}</a> : null}
            {family && family.children.length > 0 ? (
              <ul className="flex flex-col gap-1">
                {family.children.map((child) => (
                  <li key={child.jobId}><a className="inline-flex min-h-11 items-center underline" href={`/jobs/job/${child.jobId}?business=${business}`} target="_blank" rel="noopener noreferrer">{child.address || child.title} · {child.stage}</a></li>
                ))}
              </ul>
            ) : null}
          </details>
        ) : null}
      </header>
      <JobWorkspaceNav current={workspace} onChange={setWorkspace} documents={quotesLoaded && invoicesLoaded ? quotes.length + invoices.length : null} contacts={job.contacts.length} disabled={Boolean(busy || quoteBusy)} />
      {busy || quoteBusy ? <p role="status" className="rounded-xl bg-neutral-100 px-3 py-2 text-sm">{busy || "Saving…"}</p> : null}
      {note ? <p role="status" className="rounded-xl bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900">{note}</p> : null}
      {error ? <ErrorBanner message={error} /> : null}
      {(financialReview || financialError) && workspace !== "documents" ? <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm">Financial records need review before acting. Open Documents for details.</p> : null}
      {!job.operationalWorkflow?<CallReturnPrompt
        business={business}
        jobId={id}
        job={{ jobId: id, business, status: job.status, vacant: job.vacant, hasEmail: job.contacts.some((contact) => contact.email.includes("@")) }}
      />:null}
      {workspace === "work" && vacantAccess && !job.operationalWorkflow ? <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-relaxed text-amber-950">{guidedNext(job.status, true)?.text}</p> : null}
      <section id="job-workspace-work" aria-label="Work" className={workspace === "work" ? "grid gap-4 min-w-0 min-[1100px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] min-[1100px]:items-start" : "hidden"}>
        {job.operationalWorkflow?<div className="flex flex-col gap-4 min-w-0"><WorkflowVisitPanel display={job.operationalWorkflow} business={business} jobId={id} onReload={load}/>{manualCalendar&&job.operationalWorkflow.kind==="verified"?<ManualProviderPanel key={manualCalendar.selectionId} selection={manualCalendar} onReload={load}/>:null}</div>:<>
        <div className="flex min-w-0 flex-col gap-4">
        {reviewContact ? (
          <section className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
            <p className="text-sm font-semibold text-amber-950">Contact details not confirmed</p>
            <p className="text-sm text-amber-950">No usable tenant phone or email is recorded. Verify the contact, or confirm the correct access arrangement. Do not guess a recipient.</p>
            <JobsButton type="button" disabled={Boolean(busy || quoteBusy)} onClick={() => setWorkspace("contacts")}>{contactReviewLabel}</JobsButton>
          </section>
        ) : <NextStepCard
          compact
          jobId={id}
          business={business}
          onSent={() => void load()}
          onSkip={(step) => { void run("skipStep", { step }, "Saving"); }}
          actionBusy={Boolean(busy)}
          view={nextView}
        />}
        {reportFieldDraftEnabled&&!testInvoice?<a href={`/jobs/reports/plumbing?business=${business}&jobId=${encodeURIComponent(job.jobId)}`} className="flex min-h-11 items-center justify-between rounded-xl border border-slate-200 bg-white p-3 text-sm font-semibold text-slate-900">Site report & checklist <span aria-hidden="true">›</span></a>:null}
        <details className="rounded-2xl border border-neutral-300 px-4 py-3">
          <summary className="min-h-11 cursor-pointer font-semibold">Step history and checklist</summary>
          <div className="mt-2">
            <StepsBoard
              business={business}
              jobId={id}
              job={{
                jobId: id,
                business,
                status: job.status,
                vacant: job.vacant || family?.access === "vacant",
                contactParty: job.contactParty,
                neighbour: family?.neighbour === true || job.contacts.some((contact) => contact.role === "neighbour"),
                fence: /fence/i.test(`${job.title} ${job.description}`),
                hasEmail: job.contacts.some(usableContactEmail),
                hasPhone: job.contacts.some(usableContactPhone),
                scheduled: job.scheduled,
              }}
              logs={job.stepLogs ?? []}
              inferred={{
                introStatus: job.introEmailStatus,
                introAt: job.introEmailAt,
                introSkippedAt: job.introSkippedAt,
                firstBookingAt: job.firstBookingAt,
                smsSkippedAt: job.smsSkippedAt,
                scheduled: job.scheduled,
                bookSkippedAt: job.bookSkippedAt,
                departedAt: job.departedAt,
                visitDepartedAt: job.visitDepartedAt,
                departSkippedAt: job.departSkippedAt,
                completedAt: job.completedAt,
                completionEmailed: job.completionEmailed,
                keyPickupDate: job.keyPickupDate,
                keysCollectedAt: job.keysCollectedAt,
                keysReturned: job.keysReturned,
                keysReturnedAt: job.keysReturnedAt,
              }}
              onChanged={() => void load()}
            />
          </div>
        </details>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
        {scope ? (
          <details className="group rounded-xl border border-neutral-200 px-3 py-2">
            <summary className="min-h-11 cursor-pointer font-semibold">
              <span className="inline-block leading-[2.75rem]">Work description</span>
              <span className="mb-2 line-clamp-2 break-words text-sm font-normal leading-relaxed text-neutral-700 group-open:hidden">{scope}</span>
            </summary>
            <p className="whitespace-pre-wrap break-words pb-2 text-sm leading-relaxed text-neutral-700">{scope}</p>
          </details>
        ) : null}
        {!vacantAccess && guide ? <p className="rounded-xl bg-neutral-50 px-3 py-2 text-sm leading-relaxed text-neutral-700">{guide.text}</p> : null}
        <details className="rounded-xl border border-neutral-200 px-3 py-2">
          <summary className="min-h-11 cursor-pointer font-semibold leading-[2.75rem]">Change status</summary>
          {guide?.nextStatus ? (
            <div className="mb-3 flex flex-col gap-2 border-b border-neutral-200 pb-3">
              <StatusCatchUp business={business} jobId={id} from={job.status} quoteState={currentQuoteProgress} preset={guide.nextStatus} onSaved={() => void load()} tone="desk" />
              <ActionHint id="confirmChase" />
            </div>
          ) : null}
          <StatusCatchUp business={business} jobId={id} from={job.status} quoteState={currentQuoteProgress} onSaved={() => void load()} tone="desk" />
        </details>
        <section className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3">
          <label className="flex min-h-11 items-center gap-3 text-base">
            <input type="checkbox" className="h-6 w-6 accent-black" checked={job.vacant} disabled={Boolean(busy)} onChange={(event) => void run("vacant", { vacant: event.target.checked, date: pickup }, "Saving")} />
            Vacant, collect keys
          </label>
          <ActionHint id="vacant" />
          {job.vacant ? (
            <>
              <input type="date" value={pickup} onChange={(event) => setPickup(event.target.value)} className={dateTimeFieldClass} />
              {nativeKey ? (
                <div className="hidden flex-col gap-2 min-[1100px]:flex">
                  <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => setConfirmKey(true)}>{keyEmailLabel}</JobsButton>
                  <ActionHint id="keyEmail" />
                  {confirmKey ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-sm">{keyEmailConfirmText}</p>
                      <p className="text-sm">To: {keyMailShownTo({ title: job.title, address: job.address, phones: job.contacts.map((contact) => contact.phone), pmEmail: job.pmEmail }) || "no property manager email"}</p>
                      {job.keyEmailStatus.trim().toLowerCase() === "sent" ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={forceKey} onChange={(event) => setForceKey(event.target.checked)} />{keyEmailForceText}</label> : null}
                      <JobsButton type="button" disabled={Boolean(busy)} onClick={() => void run("keyEmail", { pickupDate: pickup, confirm: true, force: forceKey }, "Sending").then(() => setConfirmKey(false))}>Confirm</JobsButton>
                      <JobsButton type="button" variant="outline" onClick={() => setConfirmKey(false)}>Cancel</JobsButton>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <p className="text-sm">Key email: {job.keyEmailStatus || "none"}</p>
              <label className="flex min-h-14 items-center gap-3 text-base">
                <input type="checkbox" className="h-6 w-6 accent-black" checked={Boolean(job.keysCollectedAt)} disabled={Boolean(busy)} onChange={(event) => void run("keysCollected", { collected: event.target.checked }, "Saving")} />
                Keys collected{job.keysCollectedAt ? ` · ${job.keysCollectedAt.slice(0, 16).replace("T", " ")}` : ""}
              </label>
              {job.keysCollectedAt ? <FieldStepChecklist business={business} jobId={id} stepKey="keys_collected" status={job.status} vacant record={false} /> : null}
              <label className="flex min-h-14 items-center gap-3 text-base">
                <input type="checkbox" className="h-6 w-6 accent-black" checked={job.keysReturned} disabled={Boolean(busy)} onChange={(event) => void run("keys", { returned: event.target.checked }, "Saving")} />
                Keys returned{job.keysReturnedAt ? ` · ${job.keysReturnedAt.slice(0, 16).replace("T", " ")}` : ""}
              </label>
            </>
          ) : null}
        </section>
        <a href={`/jobs/job/${id}/sms?business=${business}`} target="_blank" rel="noopener noreferrer" className="flex min-h-14 items-center justify-center rounded-xl border border-neutral-300 bg-white text-base font-semibold text-black">
          Text this job
        </a>
        <ActionHint id="textJob" />
        </div>
      </>}
      </section>
      <section id="job-workspace-documents" aria-label="Documents" className={workspace === "documents" ? "flex flex-col gap-4 min-w-0" : "hidden"}>
        {financialReview||financialError?<HistoricalFinancialPanel quotes={quotes} invoices={invoices} error={financialError}/>:null}
        <div className="grid gap-6 min-[1100px]:grid-cols-2 min-[1100px]:items-start">
          <div className="min-w-0 space-y-4">
        {!financialReview&&!financialError&&listPlaceholder(quotesLoaded, quotes.length) !== "empty" ? (
          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">Quotes</h2>
            {listPlaceholder(quotesLoaded, quotes.length) === "loading" ? <p className="text-sm">Loading quotes</p> : <label className="flex flex-col gap-1 text-base">
              Search quotes
              <input value={quoteQuery} onChange={(event) => setQuoteQuery(event.target.value)} placeholder="Quote number or description" className={fieldClass} />
            </label>}
            {quotesLoaded ? quotes.filter((quote) => {
              const needle = quoteQuery.trim().toLowerCase();
              if (!needle) return true;
              return [quote.quoteId, quote.description, quote.emailText, job.address].join("\n").toLowerCase().includes(needle);
            }).map((quote) => (
              <div key={quote.pageId} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
                <p className="text-base font-semibold">{quote.quoteId || "Draft"} · {quote.status || "draft"}</p>
                {quote.amountEx ? <p className="text-base">${quote.amountEx} ex GST · ${quote.amountInc} incl GST</p> : null}
                {quote.description ? <p className="text-base">{quote.description}</p> : null}
                {quote.emailText ? <textarea readOnly value={quote.emailText} rows={8} className={`${fieldClass} py-3`} /> : null}
                {quote.docId ? <a href={`https://docs.google.com/document/d/${quote.docId}`} className="inline-flex min-h-11 w-fit items-center self-start text-base font-semibold underline" target="_blank" rel="noopener noreferrer">Edit doc</a> : null}
                <FormalArchiveLinks versions={quote.formalPdfVersions} onRefresh={()=>refreshInvoices(job)}/>
                {quote.pdfUrl ? <a key={quote.pdfUrl} href={quote.pdfUrl} className="inline-flex min-h-11 w-fit items-center self-start text-base font-semibold underline" target="_blank" rel="noopener noreferrer">PDF</a> : null}
                {quoteDecision && quote.source === "formal" ? (
                  <label className="flex flex-col gap-1 text-base">
                    Accepted / Rejected
                    <select disabled={Boolean(busy || quoteBusy)} aria-busy={quoteBusy === quote.pageId} value={quoteDecisionMark(quote.status)} onChange={(event) => {
                      const value = event.target.value;
                      if (value !== "approve" && value !== "reject") return;
                      void updateQuote(quote, { mode: "quoteDecision", decision: value, pageId: quote.pageId, title: job.title, address: job.address }, "The quote was not filed.");
                    }} className={fieldClass}>
                      <option value="">Not marked</option>
                      <option value="approve">Accepted</option>
                      <option value="reject">Rejected</option>
                    </select>
                    <ActionHint id="quoteAccept" />
                    {quoteBusy === quote.pageId ? <span role="status" className="text-sm text-neutral-500">Saving…</span> : null}
                  </label>
                ) : null}
                {quoteVariation && quote.source === "formal" ? (
                  variationAsk === quote.pageId ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-base">{deskConfirmAsk("Variation")}</p>
                      <p className="text-xs text-neutral-500">{actionHint("deskConfirm")}</p>
                      <JobsButton type="button" disabled={Boolean(busy || quoteBusy)} onClick={() => {
                        void withExclusiveAction(quoteActionLock, async () => {
                          setBusy("variation");
                          setError("");
                          setNote("");
                          try {
                            const result = await postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteVariation", action: "next", business, jobId: id, pageId: quote.pageId, title: job.title, address: job.address });
                            setNote(result.message); setVariationAsk(""); refreshInvoices(job);
                          } catch { setError("The variation was not filed."); }
                          finally { setBusy(""); }
                        });
                      }}>{busy === "variation" ? deskBusyLabel : deskConfirmYes}</JobsButton>
                      <JobsButton type="button" variant="outline" disabled={Boolean(busy || quoteBusy)} onClick={() => setVariationAsk("")}>{deskConfirmNo}</JobsButton>
                    </div>
                  ) : (
                    <JobsButton type="button" variant="outline" disabled={Boolean(busy || quoteBusy)} onClick={() => setVariationAsk(quote.pageId)}>Variation</JobsButton>
                  )
                ) : null}
                {quote.quoteId && showsQuotePdfCheck(job.title, job.address) && quote.status !== "accepted" ? (
                  <JobsButton type="button" variant="outline" disabled={Boolean(busy || quoteBusy)} onClick={() => void updateQuote(quote, { mode: "quoteAccept", title: job.title, address: job.address, number: quote.quoteId }, "The quote was not marked accepted.", "accepted")}>
                    {quoteBusy === quote.pageId ? deskBusyLabel : "Mark accepted"}
                  </JobsButton>
                ) : null}
                {quote.quoteId && showsQuotePdfCheck(job.title, job.address) && quote.status === "draft" ? (
                  <>
                    <JobsButton type="button" variant="outline" disabled={Boolean(busy || quoteBusy)} onClick={() => void updateQuote(quote, { mode: "quoteMarkSent", title: job.title, address: job.address, number: quote.quoteId }, "The shadow quote was not updated.", "sent")}>
                      {quoteBusy === quote.pageId ? deskBusyLabel : "Mark sent"}
                    </JobsButton>
                    <ActionHint id="quoteMarkSent" />
                  </>
                ) : null}
              </div>
            )) : null}
          </section>
        ) : null}
        {financialVerified?<QuoteEntry
          prominent={quotingStatus(job.status)}
          href={quoteWorkspaceHref({business,jobId:id,title:job.title,address:job.address,customer:job.customer,description:job.description})}
          busy={Boolean(busy)}
        />:null}
          </div>
          <div className="min-w-0 space-y-4">
        {!financialReview&&!financialError&&(testInvoice || invoiceLive) ? (
          <section className="flex flex-col gap-3">
            <h2 className="text-lg font-semibold">Invoices</h2>
            {listPlaceholder(invoicesLoaded, invoices.length) === "loading" ? <p className="text-sm">Loading invoices</p> : null}
            {listPlaceholder(invoicesLoaded, invoices.length) === "empty" ? <p className="text-sm">No invoice yet.</p> : null}
            <JobsButton type="button" disabled={!financialVerified} onClick={() => { setInvoiceKey((current) => current + 1); setInvoiceOpen(true); }}>Tax Invoice</JobsButton>
            <ActionHint id="openInvoice" />
            {invoices.map((invoice) => (
              <div key={invoice.id} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
                <p className="text-base font-semibold">{invoice.invoiceNumber || "Invoice"}{invoice.dueDate ? ` · due ${invoice.dueDate}` : ""}{invoice.paidAt ? ` · ${invoicePaidPhrase(invoice.paidAt)}` : invoice.sent ? ` · ${invoiceSentPhrase(invoice.sentAt)}` : " · Draft"}{overdueLabel({ dueDate: invoice.dueDate, today: melbourneIssueDate(new Date()), sent: invoice.sent === true, paid: Boolean(invoice.paidAt) }) ? ` · ${overdueLabel({ dueDate: invoice.dueDate, today: melbourneIssueDate(new Date()), sent: invoice.sent === true, paid: Boolean(invoice.paidAt) })}` : ""}{invoice.reminderSentAt ? ` · Reminder sent ${invoice.reminderSentAt}` : ""}</p>
                {invoice.amountEx || invoice.amountInc ? <p className="text-base">{invoice.amountEx ? `${invoice.amountEx} ex GST` : ""}{invoice.amountInc ? ` · ${invoice.amountInc} incl GST` : ""}</p> : null}
                {invoice.docId ? <a href={`https://docs.google.com/document/d/${invoice.docId}`} className="inline-flex min-h-11 w-fit items-center self-start text-base font-semibold underline" target="_blank" rel="noopener noreferrer">Edit doc</a> : null}
                {invoice.pdfUrl ? <a key={invoice.pdfUrl} href={invoice.pdfUrl} className="inline-flex min-h-11 w-fit items-center self-start text-base font-semibold underline" target="_blank" rel="noopener noreferrer">PDF</a> : null}
              </div>
            ))}
          </section>
        ) : null}
          </div>
        </div>
      </section>
      <section id="job-workspace-contacts" aria-label="Contacts" className={workspace === "contacts" ? "grid gap-6 min-w-0 min-[1100px]:grid-cols-2 min-[1100px]:items-start" : "hidden"}>
        <div className="flex min-w-0 flex-col gap-4">
        <section className="flex flex-col gap-2">
          <p className="text-sm font-semibold">Neighbour contacted: {job.neighbour}</p>
          {nextNeighbour ? (
            <>
            <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void run("neighbour", { current: job.neighbour }, "Saving")}>
              Confirm {nextNeighbour}
            </JobsButton>
            <ActionHint id="neighbour" />
            </>
          ) : null}
        </section>
        {groups.map((group) => {
          const people = job.contacts.filter((contact) => contact.role === group.role);
          if (job.vacant && (group.role === "tenant" || group.role === "owner")) return null;
          return (
            <section key={group.role} className="flex flex-col gap-2">
              <h2 className="text-lg font-semibold">{group.title}</h2>
              {people.length === 0 ? <p className="text-base">None yet.</p> : null}
              {people.map((contact) => (
                <ContactRow
                  key={contact.pageId}
                  contact={contact}
                  address={job.address}
                  busy={busy}
                  business={business}
                  jobId={id}
                  pmEmail={job.pmEmail}
                  bounced={Boolean(job.introBouncedAt)}
                  onMute={() => void load()}
                  onSave={(fields) => void run("edit", { pageId: contact.pageId, address: job.address, ...fields }, "Saving")}
                  onRemove={() => void run("remove", { pageId: contact.pageId }, "Removing")}
                />
              ))}
            </section>
          );
        })}
        </div>
        <div className="flex min-w-0 flex-col gap-4">
        <form
          className={failed === "add" ? "flex flex-col gap-3 rounded-2xl border border-red-600 p-4" : "flex flex-col gap-3"}
          onSubmit={(event) => {
            event.preventDefault();
            void run("add", { role, name, phone, email, note: role === "other" ? relation : "", address: job.address }, "Saving").then((saved) => {
              if (!saved) return;
              setName("");
              setPhone("");
              setEmail("");
              setRelation("");
            });
          }}
        >
          <h2 className="text-lg font-semibold">Add contact</h2>
          <select value={role} onChange={(event) => setRole(contactRoleValue(event.target.value))} className={redBorder(fieldClass, failed === "add")}>
            {contactRoles.map((item) => <option key={item} value={item}>{contactRoleTitle(item)}</option>)}
          </select>
          {role === "other" && suggestions.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-slate-600">Reuse from same address</p>
              {suggestions.map((item) => (
                <button
                  key={`${item.phone}-${item.name}`}
                  type="button"
                  disabled={Boolean(busy)}
                  className="inline-flex min-h-11 items-center gap-2 rounded-2xl border border-black bg-white px-3 text-left text-base font-semibold"
                  onClick={() => void run("add", { role: "other", name: item.name, phone: item.phone, email: item.email, note: item.note, address: job.address }, "Saving")}
                >
                  <TemporaryBadge business={business} note={item.note} />
                  <span>{item.name || "Temporary contact"}{item.phone ? ` · ${item.phone}` : ""}</span>
                </button>
              ))}
            </div>
          ) : null}
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" className={redBorder(fieldClass, failed === "add")} />
          <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Mobile" inputMode="tel" className={redBorder(fieldClass, failed === "add")} />
          <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email (optional)" inputMode="email" className={redBorder(fieldClass, failed === "add")} />
          {role === "other" ? <input value={relation} onChange={(event) => setRelation(event.target.value)} placeholder="Note / relation (optional)" className={redBorder(fieldClass, failed === "add")} /> : null}
          <JobsButton type="submit" disabled={Boolean(busy)}>Add</JobsButton>
          <ActionHint id="addContact" />
        </form>
        {nativeNeighbour ? (
          <section className="hidden flex-col gap-3 rounded-2xl border border-black p-4 min-[1100px]:flex">
            <h2 className="text-lg font-semibold">{neighbourEmailLabel}</h2>
            <select value={neighbourId} onChange={(event) => setNeighbourId(event.target.value)} className={fieldClass}>
              <option value="">Neighbour</option>
              {job.contacts.filter((contact) => contact.role === "neighbour" && contact.email).map((contact) => <option key={contact.pageId} value={contact.pageId}>{contact.name || contact.email}</option>)}
            </select>
            <input value={neighbourSummary} onChange={(event) => setNeighbourSummary(event.target.value)} placeholder="Work summary" className={fieldClass} />
            <input type="date" value={neighbourDate} onChange={(event) => setNeighbourDate(event.target.value)} className={dateTimeFieldClass} />
            <input value={neighbourImpact} onChange={(event) => setNeighbourImpact(event.target.value)} placeholder="Impact, optional" className={fieldClass} />
            <JobsButton type="button" variant="outline" disabled={Boolean(busy) || !neighbourId} onClick={() => setConfirmNeighbour(true)}>{neighbourEmailLabel}</JobsButton>
            <ActionHint id="neighbourEmail" />
            {confirmNeighbour ? (
              <div className="flex flex-col gap-2">
                <p className="text-sm">{neighbourEmailConfirmText}</p>
                <JobsButton type="button" disabled={Boolean(busy)} onClick={() => void run("neighbourEmail", { contactId: neighbourId, summary: neighbourSummary, date: neighbourDate, impactLine: neighbourImpact, confirm: true }, "Sending").then(() => setConfirmNeighbour(false))}>Confirm</JobsButton>
                <JobsButton type="button" variant="outline" onClick={() => setConfirmNeighbour(false)}>Cancel</JobsButton>
              </div>
            ) : null}
          </section>
        ) : null}
        </div>
      </section>
    </Screen>
    </WorkspaceFrame>
  );
}

function QuoteEntry({ prominent, href }: { prominent: boolean; href: string; busy: boolean }) {
  const button = <a href={href} target="_blank" rel="noopener noreferrer" className="flex min-h-14 items-center justify-center rounded-2xl bg-black px-4 text-lg font-semibold text-white">Create Quote</a>;
  if (prominent) return button;
  return <a href={href} target="_blank" rel="noopener noreferrer" className="text-base font-semibold underline">Create Quote</a>;
}

function contactRoleValue(value: string): ContactRole {
  return contactRoles.includes(value as ContactRole) ? (value as ContactRole) : "tenant";
}

function ContactRow({
  contact,
  address,
  busy,
  business,
  jobId,
  pmEmail,
  bounced,
  onMute,
  onSave,
  onRemove,
}: {
  contact: JobContact;
  address: string;
  busy: string;
  business: Business;
  jobId: string;
  pmEmail: string;
  bounced?: boolean;
  onMute: () => void;
  onSave: (fields: { role: ContactRole; name: string; phone: string; email: string; note: string }) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState<ContactRole>(contact.role);
  const [name, setName] = useState(contact.name);
  const [phone, setPhone] = useState(contact.phone);
  const [email, setEmail] = useState(contact.email);
  const [note, setNote] = useState(contact.note ?? "");
  return (
    <div className="rounded-2xl border border-black p-3">
      <p className="flex flex-wrap items-center gap-2 text-base font-semibold">
        {contact.role === "other" ? <TemporaryBadge business={business} note={contact.note} /> : null}
        <span>{contact.name || contactRoleTitle(contact.role)}</span>
      </p>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <PhoneValue value={contact.phone} muted={contact.phoneMuted} badge={wrongPhoneLabel} onCall={() => writeCallPending(jobId, business)} />
        {contact.phone && contact.email ? <span>·</span> : null}
        <MutedValue value={contact.email} muted={contact.emailMuted} badge={wrongEmailLabel} />
      </p>
      {contact.role === "tenant" ? (
        <TenantMuteControls
          business={business}
          jobId={jobId}
          address={address}
          tenantName={contact.name}
          phone={contact.phone}
          email={contact.email}
          phoneMuted={contact.phoneMuted}
          emailMuted={contact.emailMuted}
          pmEmail={pmEmail}
          bounced={bounced}
          onChanged={onMute}
        />
      ) : null}
      {contactSaveLine(contact.googleStatus) ? <p className="text-sm">{contactSaveLine(contact.googleStatus)}</p> : null}
      <p className="text-sm text-neutral-600">{contactDisplay(contact, address)}</p>
      {editing ? (
        <div className="mt-3 flex flex-col gap-3">
          <select value={role} onChange={(event) => setRole(contactRoleValue(event.target.value))} className={fieldClass}>
            {contactRoles.map((item) => <option key={item} value={item}>{contactRoleTitle(item)}</option>)}
          </select>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" className={fieldClass} />
          <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Mobile" inputMode="tel" className={fieldClass} />
          <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email (optional)" inputMode="email" className={fieldClass} />
          {role === "other" ? <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="Note / relation (optional)" className={fieldClass} /> : null}
          <JobsButton type="button" disabled={Boolean(busy)} onClick={() => { onSave({ role, name, phone, email, note: role === "other" ? note : "" }); setEditing(false); }}>Save</JobsButton>
          <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => setEditing(false)}>Cancel</JobsButton>
        </div>
      ) : (
        <div className="mt-2 flex gap-4">
          <button type="button" className="min-h-11 text-base underline" disabled={Boolean(busy)} onClick={() => setEditing(true)}>Edit</button>
          <button type="button" className="min-h-11 text-base underline" disabled={Boolean(busy)} onClick={onRemove}>Remove</button>
        </div>
      )}
    </div>
  );
}

function tenantSmsHref(job: JobRecord, business: Business, vacant = job.vacant): string {
  if (vacant) {
    if (!usableContactPhone({name:job.customer,phone:job.pmPhone})) return "";
    return scheduleSmsHref({
      status: job.status,
      vacant: true,
      tenantName: "",
      tenantEmail: "",
      tenantPhone: "",
      pmName: job.customer,
      pmPhone: job.pmPhone,
      brand: businessLabel(business),
      address: job.address,
      jobId: job.jobId,
      business,
      description: job.description,
    });
  }
  const people = job.contacts.filter((contact) => contact.role === "tenant" && usableContactPhone(contact));
  const first = people[0];
  if (!first) return "";
  return firstContactChooserHref({
    status: job.status,
    jobId: job.jobId,
    business,
    name: first.name,
    address: job.address,
    brand: businessLabel(business),
    phone: first.phone,
    pmName: job.customer,
    pmPhone: job.pmPhone,
    agency: job.customer,
    tenants: people,
    description: job.description,
  });
}

function stepFacts(job: JobRecord, extra: {
  bookingAllowed: boolean;
  quoteState: QuoteProgress;
  quoteFirst?: boolean;
  invoiceState: InvoiceProgress;
  invoiceReady: boolean;
  smsHref: string;
  vacant?: boolean;
  neighbour?: boolean;
}) {
  return {
    status: job.status,
    operationalWorkflow:job.operationalWorkflow,
    createdAt: job.createdAt,
    introStatus: job.introBouncedAt ? "bounced" : job.introEmailStatus,
    introAt: job.introEmailAt,
    emailThreadId: job.emailThreadId,
    emailMsgId: job.emailMsgId,
    scheduled: job.scheduled,
    departedAt: job.departedAt,
    visitDepartedAt: job.visitDepartedAt,
    openDeparture: job.openDeparture,
    completedAt: job.completedAt,
    completionEmailed: job.completionEmailed,
    smsOpenedAt: job.firstBookingAt,
    quoteState: extra.quoteState,
    quoteFirst: extra.quoteFirst,
    invoiceState: extra.invoiceState,
    bookingAllowed: extra.bookingAllowed,
    hasTenantPhone: Boolean(extra.smsHref),
    hasTenantEmail: job.contacts.some((contact) => contact.role === "tenant" && usableContactEmail(contact)),
    introBouncedAt: job.introBouncedAt,
    vacant: job.vacant || extra.vacant,
    contactParty: job.contactParty,
    customer: job.customer,
    tenant: job.contacts.find((contact) => contact.role === "tenant")?.name || job.contacts.find((contact) => contact.role === "owner")?.name || "",
    tenantCount: job.contacts.filter((contact) => contact.role === "tenant").length || job.contacts.filter((contact) => contact.role === "owner").length,
    neighbourInvolved: extra.neighbour,
    invoiceReady: extra.invoiceReady,
    introSkippedAt: job.introSkippedAt,
    smsSkippedAt: job.smsSkippedAt,
    bookSkippedAt: job.bookSkippedAt,
    quoteSkippedAt: job.quoteSkippedAt,
    departSkippedAt: job.departSkippedAt,
    photoSkippedAt: job.photoSkippedAt,
    chaseStep: job.chaseStep,
    statusStepMode: job.statusStepMode,
  };
}
