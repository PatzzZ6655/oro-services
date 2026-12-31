"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { JobsClientError, getJobs, postJobs, postJobsForm } from "@/components/jobs/api";
import { useClientReady } from "@/components/jobs/client-ready";
import { InvoiceWizard } from "@/components/jobs/invoice-wizard";
import { KeepPage } from "@/components/jobs/keep-page";
import { PhotoBurst } from "@/components/jobs/photo-burst";
import { compressJobPhotos } from "@/components/jobs/resize-image";
import { SmsPicker } from "@/components/jobs/sms-picker";
import { LeaveCompletion } from "@/components/jobs/leave-completion";
import { ErrorBanner, FieldReason, Marked, redBorder } from "@/components/jobs/field-error";
import { VisitSwitch } from "@/components/jobs/visit-switch";
import { FlowCatch } from "@/components/jobs/flow-catch";
import { LeaveJobHeader, LeaveJobPicker } from "@/components/jobs/leave-job-header";
import { ActionHint } from "@/components/jobs/action-hint";
import { catchDepartDoLabel, catchDepartSkipLabel, catchLeaveTitle, catchPhotoGoLabel, catchPhotoSkipLabel, catchPhotoTitle, leaveSkipSmsLabel } from "@/lib/job-action-hints";
import { savedPhotoCount, type PhotoBook } from "@/lib/jobs-app/photo-book";
import type { DepartResult } from "@/lib/jobs-app/types";
import { Alert, BackLink, JobsButton, JobsLink, Screen, Spinner, fieldClass } from "@/components/jobs/ui";
import { OPTIONAL_ITEMS, REQUIRED_ITEMS, checklistText } from "@/lib/jobs-app/checklist";
import { invoiceDraftKey, scopedInvoiceDraftKey } from "@/lib/jobs-app/invoice";
import {
  clearStoredLeaveDraft,
  leaveDraftDirty,
  leaveDraftScopeKey,
  parseLeaveDraft,
  readLeaveSnapshot,
  writeInvoiceHandoff,
  writeStoredLeaveDraft,
  type LeaveDraft,
} from "@/lib/jobs-app/leave-draft";
import { clearLeaveNext, parseLeaveNext, readLeaveNext, writeLeaveNext } from "@/lib/jobs-app/next-visit";
import { keptCount, LEAVE_MAX_PHOTOS } from "@/lib/jobs-app/photos";
import type { LeaveResult } from "@/lib/jobs-app/types";
import { leaveJobChoices, type LeaveChoice } from "@/lib/jobs-app/leave-heading";
import { leaveDepartCatchHidden, leaveSmsReplyHref } from "@/lib/jobs-app/sms-reply-link";
import { leaveNeedsServerVisit } from "@/lib/jobs-app/open-departure-pick";
import { isBusiness, type Business, type Contact } from "@/lib/jobs-app/types";
import { clearVisitIfMatches, leaveVisitForRequest, leaveVisitState, loadVisit, saveVisit, visitDepartedLabel, type ActiveVisit } from "@/lib/jobs-app/visit";
import { FieldStepChecklist } from "@/components/jobs/field-step-checklist";

type Step = "checklist" | "outcome" | "details";

export function LeaveScreen() {
  const requestedJob = useSearchParams().get("job") ?? "";
  const requestedBusiness = useSearchParams().get("business") ?? "";
  // A route change must remount the entire editor, not retain the previous
  // job's selected files, notes, outcome, contacts or approval state.
  return <LeaveForRequest key={JSON.stringify([requestedBusiness, requestedJob])} requestedJob={requestedJob} requestedBusiness={requestedBusiness} />;
}

function LeaveForRequest({requestedJob, requestedBusiness}: {requestedJob: string; requestedBusiness: string}) {
  const router = useRouter();
  const ready = useClientReady();
  const [gone, setGone] = useState(false);
  const [continuedStale, setContinuedStale] = useState(false);
  const [fetched, setFetched] = useState<ActiveVisit | null>(null);
  const [fetchDone, setFetchDone] = useState(false);
  const [departOffer, setDepartOffer] = useState<DepartResult | null>(null);
  const [sitePhotos, setSitePhotos] = useState<number | null>(null);
  const [photoSkipped, setPhotoSkipped] = useState(false);
  const [catchBusy, setCatchBusy] = useState(false);
  const [invoiceLive, setInvoiceLive] = useState(false);
  const [invoiceChecked, setInvoiceChecked] = useState(false);
  // Pin the visit to this editor instance; another tab can change localStorage.
  const initialVisit = useRef<ActiveVisit | null | undefined>(undefined);
  if (ready && initialVisit.current === undefined) initialVisit.current = loadVisit();
  const loaded = ready && !gone ? initialVisit.current ?? null : null;
  const visit = gone ? null : leaveVisitForRequest(fetched ?? loaded, requestedJob, requestedBusiness);
  const visitState = leaveVisitState({ visit, requestedJob, requestedBusiness, continuedStale });
  const [profile, setProfile] = useState<{ address: string; tenant: string; business: Business; status: string; departedAt: string; visitDepartedAt: string; departSkippedAt: string } | null>(null);
  const [tenants, setTenants] = useState<Contact[]>([]);
  const [reviewLink, setReviewLink] = useState("");
  const [profileMiss, setProfileMiss] = useState(false);
  const [choices, setChoices] = useState<LeaveChoice[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [warn, setWarn] = useState(false);
  const [step, setStep] = useState<Step>("checklist");
  const [outcome, setOutcome] = useState<"return" | "complete" | null>(null);
  const [notes, setNotes] = useState("");
  const [issues, setIssues] = useState("");
  const [includeVoucher, setIncludeVoucher] = useState(false);
  const [includeReview, setIncludeReview] = useState(false);
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoCount, setPhotoCount] = useState(0);
  const [photosCleared, setPhotosCleared] = useState(false);
  const [hydratedKey, setHydratedKey] = useState("");
  const [switchConfirm, setSwitchConfirm] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState("");
  const [drop, setDrop] = useState<{ kept: File[]; dropped: number } | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [result, setResult] = useState<LeaveResult | null>(null);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [finished, setFinished] = useState<ActiveVisit | null>(null);
  const [nextDate, setNextDate] = useState("");
  const [nextTime, setNextTime] = useState("");
  const [nextReady, setNextReady] = useState(false);
  const current = finished ?? visit;
  const scopeKey = visit ? leaveDraftScopeKey(visit) : "";
  const hydrated = ready && fetchDone && (!visit || hydratedKey === scopeKey);
  // Hydrate only once the actual visit and brand are known. The old draft is
  // read from its own scope and can't overwrite a different visit's input.
  useEffect(() => {
    if (!ready || !fetchDone || !visit || hydratedKey === scopeKey) return;
    const saved = parseLeaveDraft(readLeaveSnapshot(visit, initialVisit.current));
    setChecked(saved?.checked ?? []);
    setStep(saved?.step ?? "checklist");
    setOutcome(saved?.outcome || null);
    setNotes(saved?.notes ?? "");
    setIssues(saved?.issues ?? "");
    setIncludeVoucher(saved?.includeVoucher ?? false);
    setIncludeReview(saved?.includeReview ?? false);
    setPhotoCount(saved?.photoCount ?? 0);
    setPhotos([]);
    setPhotosCleared(Boolean(saved?.photoCount));
    setHydratedKey(scopeKey);
  }, [ready, fetchDone, scopeKey, hydratedKey, visit?.jobId, visit?.business]);

  useEffect(() => {
    if (!hydrated || result?.outcome !== "return" || !current || nextReady) return;
    const saved = parseLeaveNext(readLeaveNext(current));
    if (saved) { setNextDate(saved.date); setNextTime(saved.time); }
    setNextReady(true);
  }, [hydrated, result, current?.jobId, current?.business, nextReady]);

  const currentDraft = useCallback((): LeaveDraft => {
    return {
      jobId: visit?.jobId ?? "",
      business: visit?.business,
      step,
      checked,
      outcome: outcome ?? "",
      notes,
      issues,
      photoCount,
      includeVoucher,
      includeReview,
    };
  }, [visit?.jobId, visit?.business, step, checked, outcome, notes, issues, photoCount, includeVoucher, includeReview]);

  useEffect(() => {
    if (!ready) return;
    const local = initialVisit.current ?? null;
    if (!leaveNeedsServerVisit(local, requestedJob, requestedBusiness)) {
      setFetchDone(true);
      return;
    }
    const query = new URLSearchParams();
    if (requestedJob) query.set("job", requestedJob);
    if (requestedBusiness === "emoro" || requestedBusiness === "emporo") query.set("business", requestedBusiness);
    let cancel = false;
    getJobs<{ visit: ActiveVisit | null }>(`/jobs/api/leave/open?${query}`)
      .then((body) => {
        if (cancel || !body.visit) return;
        if (!leaveVisitForRequest(body.visit, requestedJob, requestedBusiness)) return;
        saveVisit(body.visit);
        setFetched(body.visit);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancel) setFetchDone(true);
      });
    return () => {
      cancel = true;
    };
  }, [ready, requestedJob, requestedBusiness]);

  useEffect(() => {
    if (!visit) return;
    let cancel = false;
    postJobs<{ book: PhotoBook }>("/jobs/api/photos", {
      action: "load",
      business: visit.business,
      jobId: visit.jobId,
      title: visit.title,
    })
      .then((body) => { if (!cancel) setSitePhotos(savedPhotoCount(body.book)); })
      .catch(() => { if (!cancel) setSitePhotos(-1); });
    return () => { cancel = true; };
  }, [visit?.jobId, visit?.business, visit?.title]);

  const profileJobId = visit?.jobId || requestedJob;
  const profileBusiness = visit?.business || (isBusiness(requestedBusiness) ? requestedBusiness : "");
  useEffect(() => {
    const jobId = profileJobId;
    const business = profileBusiness;
    if (!jobId || !isBusiness(business)) return;
    let cancel = false;
    postJobs<{ job: { address?: string; title?: string; customer?: string; status?: string; business: Business; departedAt?: string; visitDepartedAt?: string; departSkippedAt?: string; contacts?: { name?: string; role?: string; phone?: string }[] } }>("/jobs/api/job", { action: "load", business, jobId })
      .then((body) => {
        if (cancel) return;
        if (body.job.business !== business) { setProfileMiss(true); return; }
        const listed = body.job.contacts ?? [];
        const tenant = listed.find((contact) => contact.role === "tenant")?.name || body.job.customer || "";
        setTenants(listed.flatMap((contact) => {
          if (contact.role !== "tenant" || !contact.phone) return [];
          return [{ name: contact.name || "", phone: contact.phone, sms: "" }];
        }));
        setProfile({
          address: body.job.address || body.job.title || "",
          tenant,
          business: body.job.business,
          status: body.job.status ?? "",
          departedAt: body.job.departedAt ?? "",
          visitDepartedAt: body.job.visitDepartedAt ?? "",
          departSkippedAt: body.job.departSkippedAt ?? "",
        });
        setProfileMiss(false);
      })
      .catch(() => { if (!cancel) setProfileMiss(true); });
    return () => { cancel = true; };
  }, [profileJobId, profileBusiness]);

  useEffect(() => {
    if (!fetchDone || (!picking && (requestedJob || visit))) return;
    let cancel = false;
    Promise.all([
      postJobs<{ date?: string; jobs?: { business: Business; jobId: string; title: string; address: string; status: string; scheduled: string }[] }>("/jobs/api/today", {}).catch(() => null),
      postJobs<{ today?: string; jobs?: { business: Business; jobId: string; title: string; address: string; tenant?: string; status: string; scheduled: string }[] }>("/jobs/api/notes/jobs", {}).catch(() => null),
    ]).then(([today, notes]) => {
      if (cancel) return;
      const calendar = (today?.jobs ?? []).filter((job) => isBusiness(job.business)).map((job) => ({ ...job, tenant: "" }));
      const jobs = (notes?.jobs ?? []).filter((job) => isBusiness(job.business)).map((job) => ({ ...job, tenant: job.tenant ?? "" }));
      setChoices(leaveJobChoices({ today: notes?.today || today?.date || "", calendar, jobs }));
    });
    return () => { cancel = true; };
  }, [fetchDone, picking, requestedJob, visit?.jobId]);

  useEffect(() => {
    if (!ready || !hydrated || result || !visit || visitState === "mismatch") return;
    writeStoredLeaveDraft(currentDraft());
  }, [ready, hydrated, result, visit, visitState, currentDraft]);

  useEffect(() => {
    if (!ready || !hydrated || result || !visit || visitState === "mismatch") return;
    if (!leaveDraftDirty(currentDraft())) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [ready, hydrated, result, visit, visitState, currentDraft]);

  useEffect(() => {
    if (!invoiceOpen || !result || !current || invoiceChecked) return;
    let cancel = false;
    void postJobs<{ live?: boolean }>("/jobs/api/invoice", {
      mode: "invoiceList",
      business: result.business,
      jobId: current.jobId,
      title: current.title,
      address: result.address || current.address,
    }).then((listed) => {
      if (cancel) return;
      setInvoiceLive(listed.live === true);
      setInvoiceChecked(true);
    }).catch(() => { if (!cancel) setInvoiceChecked(true); });
    return () => { cancel = true; };
  }, [invoiceOpen, result, current, invoiceChecked]);

  function applyVisit(next: ActiveVisit) {
    saveVisit(next);
    setFetched(next);
    setGone(false);
  }

  async function catchDepart() {
    if (!isBusiness(requestedBusiness)) { setError("Choose the job and its company first. Nothing was sent."); return; }
    const business = requestedBusiness;
    setCatchBusy(true);
    setError("");
    try {
      const result = await postJobs<DepartResult>("/jobs/api/depart", { business, jobId: requestedJob });
      applyVisit({
        business: result.business || business,
        jobId: requestedJob,
        title: result.jobTitle || result.address || "Job",
        address: result.address || "",
        departedAt: result.departedAt,
      });
      setDepartOffer(result);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The departure was not recorded. Nothing was sent.");
    } finally {
      setCatchBusy(false);
    }
  }

  async function catchSkipToSms() {
    if (!isBusiness(requestedBusiness)) { setError("Choose the job and its company first. Nothing was sent."); return; }
    const business = requestedBusiness;
    setCatchBusy(true);
    setError("");
    try {
      await postJobs("/jobs/api/leave/open", {
        action: "skip-depart",
        jobId: requestedJob,
        business,
        title: profile?.address || "",
        address: profile?.address || "",
        status: profile?.status || "",
      });
      setDepartOffer(null);
      router.push(leaveSmsReplyHref(requestedJob, business, "leave"));
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The departure was not skipped. Nothing was sent.");
    } finally {
      setCatchBusy(false);
    }
  }

  async function catchSkipDepart() {
    if (!isBusiness(requestedBusiness)) { setError("Choose the job and its company first. Nothing was sent."); return; }
    const business = requestedBusiness;
    setCatchBusy(true);
    setError("");
    try {
      const saved = await postJobs<{ visit: ActiveVisit; sends: false }>("/jobs/api/leave/open", { action: "skip-depart", jobId: requestedJob, business });
      setDepartOffer(null);
      applyVisit(saved.visit);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The departure was not skipped. Nothing was sent.");
    } finally {
      setCatchBusy(false);
    }
  }

  async function catchSkipPhotos() {
    if (!visit) return;
    setCatchBusy(true);
    try {
      await postJobs("/jobs/api/leave/open", { action: "skip-photo", jobId: visit.jobId, business: visit.business });
      setPhotoSkipped(true);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The photos were not skipped. Nothing was sent.");
    } finally {
      setCatchBusy(false);
    }
  }

  function clearDeparture() {
    const target = visit ?? leaveVisitForRequest(loaded, requestedJob, requestedBusiness);
    clearVisitIfMatches(target);
    clearStoredLeaveDraft(target, initialVisit.current);
    setGone(true);
    router.push("/jobs");
    router.refresh();
  }

  function leaveDone() {
    try {
      if (invoiceOpen && current) {
        const key = scopedInvoiceDraftKey(invoiceDraftKey, current.business, current.jobId);
        const stored = JSON.parse(sessionStorage.getItem(key) ?? "null") as { jobId?: string; business?: string } | null;
        if (stored?.jobId?.replace(/-/g,"") === current.jobId.replace(/-/g,"") && stored?.business === current.business) sessionStorage.removeItem(key);
      }
    } catch {
      // Ignore a blocked store.
    }
    clearLeaveNext(current);
    router.push("/jobs");
    router.refresh();
  }

  useEffect(() => {
    if (!nextReady || result?.outcome !== "return" || !current) return;
    writeLeaveNext({ jobId: current.jobId, business: current.business, date: nextDate, time: nextTime });
  }, [nextReady, result, current, nextDate, nextTime]);

  const headerBusiness: Business | "" = profile?.business || visit?.business || (requestedBusiness === "emporo" || requestedBusiness === "emoro" ? requestedBusiness : "");
  useEffect(() => {
    if (outcome !== "complete") return;
    const jobId = visit?.jobId || requestedJob;
    const business = headerBusiness === "emporo" || headerBusiness === "emoro" ? headerBusiness : "";
    const address = profile?.address || visit?.address || "";
    if (!jobId || !business) return;
    let cancel = false;
    postJobs<{ reviewLink?: string }>("/jobs/api/leave/open", { action: "review-link", jobId, business, address })
      .then((body) => { if (!cancel) setReviewLink(typeof body.reviewLink === "string" ? body.reviewLink : ""); })
      .catch(() => undefined);
    return () => { cancel = true; };
  }, [outcome, visit?.jobId, visit?.address, requestedJob, headerBusiness, profile?.address]);
  function requestClear() {
    if (busy || catchBusy) return;
    if (visit && leaveDraftDirty(currentDraft())) { setClearConfirm(true); return; }
    clearDeparture();
  }

  function requestSwitch() {
    if (busy || catchBusy) return;
    if (picking) { setPicking(false); return; }
    if (photos.length > 0) { setSwitchConfirm(true); return; }
    setPicking(true);
  }

  const jobHeader = (
    <>
    <LeaveJobHeader
      address={profile?.address || result?.address || visit?.address || ""}
      title={result?.jobTitle || visit?.title || ""}
      tenant={profile?.tenant || result?.tenant || ""}
      business={headerBusiness}
      onSwitch={(requestedJob || visit) && !busy && !catchBusy ? requestSwitch : undefined}
    />
    {clearConfirm ? <section className="rounded-2xl border border-neutral-300 p-3 space-y-2" role="alert">
      <p>Clearing this departure will also discard this job's unsaved checklist, notes and selected photos. Other jobs stay untouched.</p>
      <JobsButton type="button" variant="outline" onClick={() => setClearConfirm(false)}>Keep this draft</JobsButton>
      <JobsButton type="button" onClick={clearDeparture}>Clear this departure and draft</JobsButton>
    </section> : null}
    {switchConfirm ? <section className="rounded-2xl border border-neutral-300 p-3 space-y-2" role="alert">
      <p>Your notes and checklist stay with this job. Selected photos cannot be retained when switching; you will need to select them again.</p>
      <JobsButton type="button" variant="outline" onClick={() => setSwitchConfirm(false)}>Stay on this job</JobsButton>
      <JobsButton type="button" onClick={() => { setSwitchConfirm(false); setPicking(true); }}>Switch job</JobsButton>
    </section> : null}
    </>
  );

  if (picking && (ready && hydrated && fetchDone)) {
    return (
      <KeepPage>
        <Screen title="Leave" back={<BackLink href="/jobs" />}>
          {jobHeader}
          {choices === null ? <Spinner label="Opening" /> : <LeaveJobPicker jobs={choices} />}
        </Screen>
      </KeepPage>
    );
  }

  if (!ready || !hydrated || !fetchDone) {
    return (
      <KeepPage>
        <Screen title="Leave">
          <Spinner label="Opening" />
        </Screen>
      </KeepPage>
    );
  }

  if (result && current && result.outcome === "complete" && invoiceOpen && !invoiceChecked) {
    return (
      <KeepPage>
        <Screen title="Tax invoice">
          <Spinner label="Opening" />
        </Screen>
      </KeepPage>
    );
  }

  if (result && current && result.outcome === "complete" && invoiceOpen) {
    return (
      <KeepPage>
        <InvoiceWizard
          business={result.business}
          jobId={current.jobId}
          clientName={result.tenant}
          address={result.address || current.address}
          testJob={result.testLeave === true}
          liveInvoice={invoiceLive && result.testLeave !== true}
          hideEmail
          onBack={() => setInvoiceOpen(false)}
          onDone={leaveDone}
        />
      </KeepPage>
    );
  }

  if (result && current) {
    return (
      <KeepPage>
      <Screen title="Leave" back={<BackLink href="/jobs" />}>
        {jobHeader}
        <p className="whitespace-pre-wrap text-lg">{result.summary || "Visit recorded."}</p>
        <FieldStepChecklist business={result.business} jobId={current.jobId} stepKey="photos_leave" />
        {result.driveLink ? (
          <JobsLink href={result.driveLink} variant="outline">
            Open photo folder
          </JobsLink>
        ) : null}
        {result.completionLine ? <p className="text-base">{result.completionLine}</p> : null}
        {result.pmEmailedTo ? <p className="text-base">Completion email sent to: {result.pmEmailedTo}</p> : null}
        {result.outcome === "complete" && result.voucherCode ? (
          <section className="rounded-2xl border border-black px-4 py-4">
            <p className="text-sm">$60 thank-you voucher</p>
            <p className="mt-1 break-all text-2xl font-semibold tracking-wide">{result.voucherCode}</p>
            {result.voucherExpiry ? <p className="mt-2 text-base">Valid until {result.voucherExpiry}</p> : null}
          </section>
        ) : null}
        {result.outcome === "complete" && result.testLeave !== true ? (
          <LeaveCompletion
            business={result.business}
            jobId={current.jobId}
            address={result.address || current.address}
            jobTitle={result.jobTitle || current.title}
            initial={result.completion}
          />
        ) : result.testLeave ? null : (
          <SmsPicker
            jobId={current.jobId}
            contacts={result.contacts}
            topSms={result.sms}
            address={result.address || current.address}
            jobTitle={result.jobTitle || current.title}
            allowManual={result.contacts.length === 0}
            nextVisit={
              result.outcome === "return"
                ? {
                    brand: result.brand,
                    address: result.address || current.address,
                    date: nextDate,
                    time: nextTime,
                    onDate: setNextDate,
                    onTime: setNextTime,
                  }
                : null
            }
          />
        )}
        {result.outcome === "complete" ? (
          <>
            <JobsButton type="button" onClick={() => setInvoiceOpen(true)}>
              Create Tax Invoice
            </JobsButton>
            <JobsButton type="button" variant="outline" onClick={leaveDone}>
              Skip
            </JobsButton>
            <ActionHint id="leaveSkipInvoice" />
          </>
        ) : (
          <JobsButton type="button" variant="outline" onClick={leaveDone}>
            Done
          </JobsButton>
        )}
      </Screen>
      </KeepPage>
    );
  }

  if (!visit || blocked) {
    return (
      <KeepPage>
      <Screen title="Leave" back={<BackLink href="/jobs" />}>
        {requestedJob || blocked ? jobHeader : null}
        {!blocked && requestedJob && !isBusiness(requestedBusiness) ? <Alert>Choose this job from Jobs so its company can be confirmed. Nothing was sent.</Alert> : null}
        {!blocked && requestedJob && isBusiness(requestedBusiness) && !profile && !profileMiss ? <Spinner label="Opening" /> : null}
        {!blocked && requestedJob && isBusiness(requestedBusiness) && (profileMiss || (profile && !leaveDepartCatchHidden(profile))) ? (
          <>
            <button type="button" disabled={catchBusy} onClick={() => void catchSkipToSms()} className="min-h-11 rounded-full bg-black px-4 text-left text-base font-semibold text-white disabled:opacity-40">{leaveSkipSmsLabel}</button>
            <ActionHint id="leaveSkipSms" />
            <FlowCatch
              title={catchLeaveTitle}
              primary={catchDepartDoLabel}
              primaryHint="catchDepartDo"
              secondary={catchDepartSkipLabel}
              secondaryHint="catchDepartSkip"
              busy={catchBusy}
              onPrimary={() => void catchDepart()}
              onSecondary={() => void catchSkipDepart()}
            />
            {error ? <Alert>{error}</Alert> : null}
            <a href={leaveSmsReplyHref(requestedJob, headerBusiness, "leave")} target="_blank" rel="noopener noreferrer" className="flex min-h-14 items-center justify-center rounded-2xl bg-black text-lg font-semibold text-white">
              Go to SMS reply
            </a>
          </>
        ) : blocked ? (
          <Alert>
            No open visit for this job. Record the departure on <span className="whitespace-nowrap">SMS reply</span> first.
          </Alert>
        ) : requestedJob ? null : choices === null ? (
          <Spinner label="Opening" />
        ) : (
          <LeaveJobPicker jobs={choices} />
        )}
        {blocked ? <VisitSwitch onClear={requestClear} onSwitch={requestSwitch} /> : null}
      </Screen>
      </KeepPage>
    );
  }

  if (visitState === "mismatch") {
    return (
      <KeepPage>
        <Screen title="Leave" back={<BackLink href="/jobs" />}>
          {jobHeader}
          <Alert>This page was opened for a different job. The open visit is still {visit.title}.</Alert>
          <p className="text-base">{visit.address}</p>
          <VisitSwitch onClear={requestClear} onSwitch={requestSwitch} />
        </Screen>
      </KeepPage>
    );
  }

  if (visitState === "stale") {
    return (
      <KeepPage>
        <Screen title="Leave" back={<BackLink href="/jobs" />}>
          {jobHeader}
          <p className="text-lg">
            You still have an open visit from {visitDepartedLabel(visit.departedAt)}: {visit.title}. Continue or switch?
          </p>
          <JobsButton type="button" onClick={() => setContinuedStale(true)}>
            Continue
          </JobsButton>
          <VisitSwitch onClear={requestClear} onSwitch={requestSwitch} />
        </Screen>
      </KeepPage>
    );
  }

  const selected = new Set(checked);
  const review = checklistText(selected);

  function toggle(item: string) {
    setChecked((current) => (current.includes(item) ? current.filter((value) => value !== item) : [...current, item]));
    setMarks((current) => {
      if (!current[item]) return current;
      const next = { ...current };
      delete next[item];
      if (Object.keys(next).length < 2) setSummary("");
      return next;
    });
  }

  function showMarks(next: Record<string, string>, banner = "") {
    setError("");
    setMarks(next);
    setSummary(Object.keys(next).length > 1 ? banner || Object.values(next).join(" ") : "");
  }

  async function send(files: File[]) {
    if (!visit) return;
    setDrop(null);
    setBusy("Sending");
    setError("");
    setMarks({});
    setSummary("");
    const form = new FormData();
    form.set("business", visit?.business ?? "");
    form.set("jobId", visit?.jobId ?? "");
    form.set("outcome", outcome ?? "");
    form.set("notes", notes);
    form.set("issues", issues);
    form.set("checklist", review.text);
    form.set("includeVoucher", outcome === "complete" && includeVoucher ? "1" : "0");
    form.set("includeReview", outcome === "complete" && includeReview ? "1" : "0");
    for (const file of files) form.append("photos", file);
    try {
      const next = await postJobsForm<LeaveResult>("/jobs/api/leave", form);
      if (visit) setFinished(visit);
      writeInvoiceHandoff({ jobId: visit.jobId, business: visit.business, notes, issues, outcome: outcome ?? "" });
      clearVisitIfMatches(visit);
      clearStoredLeaveDraft(visit, initialVisit.current);
      setResult(next);
    } catch (reason) {
      if (reason instanceof JobsClientError && reason.status === 401) {
        router.push("/jobs/login");
        return;
      }
      if (reason instanceof JobsClientError && reason.code === "no_open_visit") {
        setBlocked(true);
        return;
      }
      setError(reason instanceof JobsClientError ? reason.message : "The server did not reply. Try again.");
    } finally {
      setBusy("");
    }
  }

  async function submit(allowDrop: boolean) {
    setError("");
    setDrop(null);
    if (!outcome || (photosCleared && photos.length === 0)) return;
    try {
      setBusy("Compressing photos");
      const compressed = photos.length > 0 ? await compressJobPhotos(photos) : [];
      const count = keptCount(compressed.map((file) => file.size));
      if (photos.length > 0 && count === 0) {
        showMarks({ photos: "The photos are too large. Choose fewer." });
        setBusy("");
        return;
      }
      if (count < compressed.length && !allowDrop) {
        setDrop({ kept: compressed.slice(0, count), dropped: compressed.length - count });
        setBusy("");
        return;
      }
      await send(compressed.slice(0, count));
    } catch {
      setBusy("");
      showMarks({ photos: "This photo could not be compressed. Use a JPEG." });
    }
  }

  return (
    <KeepPage>
    <Screen
      title="Leave"
      back={
        step === "checklist" ? (
          <BackLink href="/jobs" />
        ) : (
          <button type="button" className="min-h-11 text-base font-semibold underline" onClick={() => setStep(step === "details" ? "outcome" : "checklist")}>
            Back
          </button>
        )
      }
    >
      {jobHeader}
      {sitePhotos === 0 && !photoSkipped ? (
        <FlowCatch
          title={catchPhotoTitle}
          primary={catchPhotoGoLabel}
          primaryHint="catchPhotoGo"
          secondary={catchPhotoSkipLabel}
          secondaryHint="catchPhotoSkip"
          busy={catchBusy}
          onPrimary={() => router.push(`/jobs/photos?job=${encodeURIComponent(visit.jobId)}&business=${encodeURIComponent(visit.business)}`)}
          onSecondary={() => void catchSkipPhotos()}
        />
      ) : null}
      {outcome === "complete" ? null : departOffer ? (
        <SmsPicker
          jobId={visit.jobId}
          contacts={departOffer.contacts}
          topSms={departOffer.sms}
          address={departOffer.address || visit.address}
          jobTitle={departOffer.jobTitle || visit.title}
          allowManual={departOffer.contacts.length === 0}
        />
      ) : null}
      {!busy && !catchBusy ? <VisitSwitch onClear={requestClear} onSwitch={requestSwitch} /> : null}
      {summary ? <ErrorBanner message={summary} /> : null}
      {busy ? <Spinner label={busy} /> : null}

      {step === "checklist" && !busy ? (
        <div className="flex flex-col gap-3">
          <p>Check what you finished. Leave unticked anything you did not do.</p>
          <ul className="flex flex-col gap-2">
            {REQUIRED_ITEMS.map((item) => (
              <li key={item}>
                <Marked active={Object.keys(marks)[0] === item}>
                  <label className={redBorder("flex min-h-14 items-center gap-3 rounded-2xl border border-black px-3", Boolean(marks[item]))}>
                    <input type="checkbox" className="h-6 w-6 accent-black" checked={selected.has(item)} onChange={() => toggle(item)} />
                    <span className="text-base">{item}</span>
                  </label>
                  <FieldReason message={marks[item] ?? ""} />
                </Marked>
              </li>
            ))}
            {OPTIONAL_ITEMS.map((item) => (
              <li key={item}>
                <label className="flex min-h-14 items-center gap-3 rounded-2xl border border-neutral-300 px-3">
                  <input type="checkbox" className="h-6 w-6 accent-black" checked={selected.has(item)} onChange={() => toggle(item)} />
                  <span className="text-base">
                    {item}
                    <span className="mt-1 block text-sm text-neutral-600">Optional. Leaving this unticked is fine.</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <JobsButton
            type="button"
            onClick={() => {
              if (review.missing.length === 0) {
                setMarks({});
                setSummary("");
                setStep("outcome");
                return;
              }
              const next: Record<string, string> = {};
              for (const item of review.missing) next[item] = "Not confirmed.";
              showMarks(next, "These are not confirmed.");
              setWarn(true);
            }}
          >
            Next
          </JobsButton>
        </div>
      ) : null}

      {step === "outcome" && !busy ? (
        <div className="flex flex-col gap-3">
          <p>How does this visit end?</p>
          <JobsButton type="button" onClick={() => { setOutcome("return"); setStep("details"); }}>
            Coming back
          </JobsButton>
          <ActionHint id="leaveReturn" />
          <JobsButton type="button" variant="outline" onClick={() => { setOutcome("complete"); setStep("details"); }}>
            Job complete
          </JobsButton>
          <ActionHint id="leaveComplete" />
          <p className="text-sm">Job complete closes this work order. Coming back leaves it open for another visit.</p>
        </div>
      ) : null}

      {step === "details" && !busy ? (
        <div className="flex flex-col gap-4">
          {outcome === "complete" ? <p className="text-sm">The completion message comes after this visit is recorded.</p> : null}
          <label className="flex flex-col gap-2 text-base">
            Notes (optional, dictation works)
            <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} className={`${fieldClass} py-3`} />
          </label>
          <label className="flex flex-col gap-2 text-base">
            Other issues found (optional, recorded with the visit; not in the SMS or property-manager email)
            <textarea value={issues} onChange={(event) => setIssues(event.target.value)} rows={3} className={`${fieldClass} py-3`} />
          </label>
          <Marked active={Object.keys(marks)[0] === "photos"} className="flex flex-col gap-2">
            <div className={marks.photos ? "rounded-2xl border border-red-600 p-2" : ""}>
              <PhotoBurst
                files={photos}
                max={LEAVE_MAX_PHOTOS}
                doneLabel="Done"
                disabled={Boolean(busy)}
                onChange={(next) => {
                  setPhotos(next);
                  setPhotoCount(next.length);
                  if (next.length > 0) setPhotosCleared(false);
                  setMarks((current) => {
                    if (!current.photos) return current;
                    const rest = { ...current };
                    delete rest.photos;
                    return rest;
                  });
                }}
                onDone={() => undefined}
              />
            </div>
            <FieldReason message={marks.photos ?? ""} />
          </Marked>
          {photos.length === 0 && photosCleared ? (
            <section className="rounded-2xl border border-neutral-300 p-3 space-y-2" role="alert">
              <p>Previously selected photos were not retained. Select them again, or explicitly continue without those photos.</p>
              <JobsButton type="button" variant="outline" onClick={() => { setPhotosCleared(false); setPhotoCount(0); }}>Continue without these photos</JobsButton>
            </section>
          ) : null}
          <ErrorBanner message={error} />
          <JobsButton type="button" disabled={photosCleared && photos.length === 0} onClick={() => submit(false)}>
            Submit
          </JobsButton>
          <ActionHint id="leaveSubmit" />
        </div>
      ) : null}

      {warn ? (
        <div role="alertdialog" aria-labelledby="missing-title" className="fixed inset-0 z-20 flex items-end bg-black/40 p-4">
          <div className="w-full rounded-2xl bg-white p-4">
            <h2 id="missing-title" className="text-lg font-semibold">These are not confirmed</h2>
            <ul className="mt-3 flex flex-col gap-2">
              {review.missing.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <div className="mt-4 flex flex-col gap-3">
              <JobsButton type="button" onClick={() => setWarn(false)}>
                Go back and finish
              </JobsButton>
              <JobsButton
                type="button"
                variant="outline"
                onClick={() => {
                  setWarn(false);
                  setMarks({});
                  setSummary("");
                  setStep("outcome");
                }}
              >
                Continue anyway
              </JobsButton>
            </div>
          </div>
        </div>
      ) : null}

      {drop ? (
        <div role="alertdialog" aria-labelledby="drop-title" className="fixed inset-0 z-20 flex items-end bg-black/40 p-4">
          <div className="w-full rounded-2xl bg-white p-4">
            <h2 id="drop-title" className="text-lg font-semibold">{drop.dropped} photos do not fit</h2>
            <p className="mt-2 text-base">One upload is about 4 MB. You can send the first {drop.kept.length}.</p>
            <div className="mt-4 flex flex-col gap-3">
              <JobsButton type="button" variant="outline" onClick={() => setDrop(null)}>
                Choose again
              </JobsButton>
              <JobsButton type="button" onClick={() => send(drop.kept)}>
                Upload the first {drop.kept.length}
              </JobsButton>
            </div>
          </div>
        </div>
      ) : null}
    </Screen>
    </KeepPage>
  );
}
