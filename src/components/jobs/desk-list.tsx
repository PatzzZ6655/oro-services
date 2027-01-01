"use client";

import type {DeskN2HoldReview} from "@/lib/platform/cutover/n2-hold-review";
import {N2HoldNotice} from "./n2-hold-notice";
import {HistoricalFinancialPanel} from "./historical-financial-panel";
import {FormalArchiveLinks} from "@/components/jobs/formal-archive-links";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";
import { ActionHint } from "@/components/jobs/action-hint";
import { actionHint, copyJobLabel, deskBusyLabel, deskConfirmAsk, deskConfirmNo, deskConfirmYes, deskSortEditedLabel, deskSortHint, deskSortScheduledLabel, deskSortStatusLabel, keyEmailConfirmText, keyEmailForceText, keyEmailLabel, quoteImportEmptyLabel } from "@/lib/job-action-hints";
import { InvoiceWizard } from "@/components/jobs/invoice-wizard";
import { InvoiceWorkspaceDialog } from "@/components/jobs/invoice-workspace-dialog";
import { InvoiceEmailReview } from "@/components/jobs/invoice-email";
import { amountsReady } from "@/lib/platform/billing/quote-flow";
import { quoteAskGap, quoteDescriptionFromDraft, quoteWorkspaceHref } from "@/lib/jobs-app/quote-draft-text";
import { invoiceDeskDraftKey, jobHasInstalment } from "@/lib/jobs-app/invoice";
import { keyMailShownTo } from "@/lib/platform/job-mail/letters";
import { quoteDecisionMark } from "@/lib/platform/drive/quote-decision-mark";
import { fenceDecisionMark, variationDecisionMark } from "@/lib/platform/drive/quote-variation-mark";
import { showsQuotePdfCheck } from "@/lib/platform/billing/quote-flow";
import { confirmedInvoicePaidDate, invoiceCompleteTick, invoicePaidJobStatus } from "@/lib/platform/billing/invoice-paid";
import { reminderEmail } from "@/lib/platform/billing/invoice-reminder";
import type { StoredEmail } from "@/lib/platform/billing/quote-flow";
import type { Business } from "@/lib/jobs-app/types";
import { DeskBoard, PhoneBoard } from "@/components/jobs/desk-board";
import { WorkspaceFrame } from "@/components/jobs/desk-nav";
import { deskDeleteAfterCancel, deskDeleteAfterClick, deskDeleteAfterConfirm, deskDeleteAsk, deskDeleteBusyLabel, deskDeleteCancelLabel, deskDeleteConfirmLabel, deskDeleteDoneLabel, deskDeleteLabel, deskJobScope, deskKeyPickup, deskListMainChoices, deskListScope, deskMelbourneDay, deskMoney, deskQuickCount, deskRowMatchesSearch, deskRowShown, deskRowsForListMain, deskRowsForMain, deskRowsForQuick, deskRowsShown, deskRowsSorted, deskRowsWithStatus, deskRowsWithoutJob, deskShortDate, deskSortChoice, deskSortStorageKey, mergeDeskRows, type DeskDeleteStep, type DeskListScope, type DeskQuickChip, type DeskRow, type DeskSort } from "@/lib/jobs-app/desk-list";
import { fenceQuoteStatusShown } from "@/lib/jobs-app/status-display";
import type { DocListRow } from "@/lib/jobs-app/doc-list";

function SortPicker({ sort, choices, onChange }: { sort: DeskSort; choices: { id: DeskSort; label: string }[]; onChange: (next: DeskSort) => void }) {
  return (
    <label className="inline-flex h-11 items-center">
      <span className="sr-only">Sort</span>
      <select aria-label="Sort" title={deskSortHint} value={sort} onChange={(event) => onChange(deskSortChoice(event.target.value))} className="h-11 rounded-full border border-slate-300 bg-white px-3 text-sm text-slate-800">
        {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
      </select>
    </label>
  );
}

type DeskScopeCache = Partial<Record<DeskListScope, DeskRow[]>>;

function deskCachedRows(cache: DeskScopeCache): DeskRow[] {
  return mergeDeskRows(mergeDeskRows(cache.active ?? [], cache.complete ?? []), cache.closed ?? []);
}

export function DeskList() {
  const search = useSearchParams();
  const [business, setBusiness] = useState<Business>(search.get("business") === "emporo" ? "emporo" : "emoro");
  const [rows, setRows] = useState<DeskRow[] | null>(null);
  const [customerTitles, setCustomerTitles] = useState<Record<string, string>>({});
  const [n2Reviews,setN2Reviews]=useState<Partial<Record<Business,DeskN2HoldReview>>>({});
  const reviewRequests=useRef<Record<Business,number>>({emoro:0,emporo:0});
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState("");
  const cacheRef = useRef<Partial<Record<Business, DeskScopeCache>>>({});
  const titlesRef = useRef<Partial<Record<Business, Record<string, string>>>>({});
  const businessRef = useRef<Business>(business);
  useEffect(() => {
    businessRef.current = business;
  }, [business]);
  const patchCachedRows = useCallback((businessId: Business, update: (rows: DeskRow[]) => DeskRow[]) => {
    const cache = cacheRef.current[businessId] ?? {};
    const next: DeskScopeCache = {};
    if (cache.active) next.active = update(cache.active);
    if (cache.complete) next.complete = update(cache.complete);
    if (cache.closed) next.closed = update(cache.closed);
    cacheRef.current[businessId] = next;
    if (businessRef.current === businessId) setRows(deskCachedRows(next));
  }, []);
  const markFenceQuote = useCallback((jobId: string) => {
    patchCachedRows(business, (current) => current.map((item) => item.jobId === jobId && item.quote ? deskRowShown({ ...item, quote: { ...item.quote, fenceQuote: true } }) : item));
  }, [business, patchCachedRows]);
  const [main, setMain] = useState("all");
  const [quick, setQuick] = useState<DeskQuickChip[]>([]);
  const [sort, setSort] = useState<DeskSort>("status");
  const [find, setFind] = useState("");
  const today = deskMelbourneDay(new Date());
  const [showTest, setShowTest] = useState(false);
  const [scopeLoad, setScopeLoad] = useState<"" | DeskListScope | "history">("");
  const [loadedScopes, setLoadedScopes] = useState<Record<DeskListScope, boolean>>({ active: false, complete: false, closed: false });
  const liveRows = (rows ?? []).filter((row) => showTest ? row.test : !row.test);
  const openRows = liveRows.filter((row) => deskJobScope(row.status) === "active");
  const historyReady = loadedScopes.complete && loadedScopes.closed;
  const searchingAll = Boolean(find.trim()) && (!main || main === "all") && historyReady;
  const statusRows = searchingAll ? liveRows : (!main || main === "all" ? deskRowsForListMain(liveRows, main) : deskRowsForMain(liveRows, main));
  const sorted = deskRowsSorted(deskRowsForQuick(statusRows, quick, today), sort, today);
  const shown = find.trim() ? sorted.filter((row) => deskRowMatchesSearch(row, find)) : sorted;
  const testCount = (rows ?? []).filter((row) => row.test).length;
  const historyLoading = scopeLoad === "complete" || scopeLoad === "closed" || scopeLoad === "history";
  const quickChips: { id: DeskQuickChip; label: string }[] = [
    { id: "today", label: "Today" },
    { id: "week", label: "This week" },
    { id: "to_invoice", label: "To invoice" },
    { id: "overdue", label: "Overdue" },
    { id: "key_pickup", label: "Key pickup" },
  ];
  const sortChoices: { id: DeskSort; label: string }[] = [
    { id: "status", label: deskSortStatusLabel },
    { id: "edited", label: deskSortEditedLabel },
    { id: "scheduled", label: deskSortScheduledLabel },
  ];

  useEffect(() => {
    setSort(deskSortChoice(window.localStorage.getItem(deskSortStorageKey)));
  }, []);

  const applyDocAmounts = useCallback((businessId: Business, seed: DeskRow[]) => {
    return Promise.all([
      postJobs<{ rows: DocListRow[] }>("/jobs/api/docs", { kind: "quote", business: businessId, fill: true }),
      postJobs<{ rows: DocListRow[] }>("/jobs/api/docs", { kind: "invoice", business: businessId, fill: true }),
    ]).then(([quotes, invoices]) => {
      const amounts = new Map([...quotes.rows, ...invoices.rows].map((row) => [row.id, row]));
      const paint = (row: DeskRow): DeskRow => deskRowShown({
        ...row,
        quote: row.quote && amounts.get(row.quote.pageId) ? { ...row.quote, amountInc: amounts.get(row.quote.pageId)?.amountInc || row.quote.amountInc, amountNote: amounts.get(row.quote.pageId)?.amountNote || row.quote.amountNote, fenceQuote: amounts.get(row.quote.pageId)?.fenceQuote === true || row.quote.fenceQuote === true } : row.quote,
        invoices: row.invoices.map((invoice) => amounts.get(invoice.pageId) ? { ...invoice, amountInc: amounts.get(invoice.pageId)?.amountInc, amountNote: amounts.get(invoice.pageId)?.amountNote } : invoice),
      });
      if (cacheRef.current[businessId]) patchCachedRows(businessId, (current) => current.map(paint));
      else if (businessRef.current === businessId) setRows((current) => (current ?? seed).map(paint));
    }).catch(() => undefined);
  }, [patchCachedRows]);

  const rememberScope = useCallback((businessId: Business, scope: DeskListScope, nextRows: DeskRow[], titles?: Record<string, string>) => {
    const current = cacheRef.current[businessId] ?? {};
    cacheRef.current[businessId] = { ...current, [scope]: nextRows };
    if (titles) titlesRef.current[businessId] = titles;
    if (businessRef.current !== businessId) return;
    setLoadedScopes({
      active: Boolean(cacheRef.current[businessId]?.active),
      complete: Boolean(cacheRef.current[businessId]?.complete),
      closed: Boolean(cacheRef.current[businessId]?.closed),
    });
    setRows(deskCachedRows(cacheRef.current[businessId] ?? {}));
    if (titles) setCustomerTitles(titles);
  }, []);

  const loadScope = useCallback((businessId: Business, scope: DeskListScope) => {
    const seq=scope==="active"?++reviewRequests.current[businessId]:0;
    const currentReview=()=>scope==="active"&&reviewRequests.current[businessId]===seq;
    return postJobs<{ rows: DeskRow[]; customerTitles?: Record<string, string>; n2Review?:DeskN2HoldReview }>("/jobs/api/desk", { business: businessId, scope }).then((result) => {
      const shownRows = deskRowsShown(result.rows);
      if(currentReview()){
        setN2Reviews(previous=>{
          if(result.n2Review?.business===businessId){
            const existing=previous[businessId];
            const review=result.n2Review;
            // Retain known evidence during a source failure, but mark it stale.
            const value=review.status==="unavailable"&&existing?{...existing,status:"unavailable" as const}:review;
            return {...previous,[businessId]:value};
          }
          if(previous[businessId])return {...previous,[businessId]:{...previous[businessId]!,status:"unavailable" as const}};
          return previous;
        });
      }
      rememberScope(businessId, scope, shownRows, result.customerTitles ?? titlesRef.current[businessId] ?? {});
      return shownRows;
    }).catch(error=>{
      if(currentReview())setN2Reviews(previous=>previous[businessId]?{...previous,[businessId]:{...previous[businessId]!,status:"unavailable" as const}}:previous);
      throw error;
    });
  }, [rememberScope]);

  useEffect(() => {
    const job = (search.get("job") ?? "").trim();
    if (!job || !rows) return;
    const match = rows.find((row) => row.jobId.replace(/-/g, "") === job.replace(/-/g, ""));
    if (match) {
      setOpenId(match.jobId);
      return;
    }
    if (historyReady || historyLoading) return;
    setScopeLoad("history");
    void Promise.all([loadScope(business, "complete"), loadScope(business, "closed")])
      .then(() => applyDocAmounts(business, deskCachedRows(cacheRef.current[business] ?? {})))
      .catch(() => undefined)
      .finally(() => setScopeLoad(""));
  }, [applyDocAmounts, business, historyLoading, historyReady, loadScope, rows, search]);

  function chooseSort(next: DeskSort) {
    setSort(next);
    window.localStorage.setItem(deskSortStorageKey, next);
  }

  function chooseMain(next: string) {
    setMain(next);
    const scope = next === "complete" || next === "closed" ? deskListScope(next) : "";
    if (!scope || cacheRef.current[business]?.[scope]) return;
    setScopeLoad(scope);
    setError("");
    void loadScope(business, scope)
      .then((loaded) => applyDocAmounts(business, loaded))
      .catch(() => setError(scope === "complete" ? "Complete jobs could not be loaded." : "Closed jobs could not be loaded."))
      .finally(() => setScopeLoad(""));
  }

  function loadHistory() {
    if (historyReady || historyLoading) return;
    setScopeLoad("history");
    setError("");
    void Promise.all([
      cacheRef.current[business]?.complete ? Promise.resolve(cacheRef.current[business]?.complete ?? []) : loadScope(business, "complete"),
      cacheRef.current[business]?.closed ? Promise.resolve(cacheRef.current[business]?.closed ?? []) : loadScope(business, "closed"),
    ])
      .then(() => applyDocAmounts(business, deskCachedRows(cacheRef.current[business] ?? {})))
      .catch(() => setError("Complete and Closed jobs could not be loaded."))
      .finally(() => setScopeLoad(""));
  }

  function refreshDesk() {
    const y = window.scrollY;
    const scopes: DeskListScope[] = ["active"];
    if (cacheRef.current[business]?.complete) scopes.push("complete");
    if (cacheRef.current[business]?.closed) scopes.push("closed");
    void Promise.all(scopes.map((scope) => loadScope(business, scope))).then(() => {
      requestAnimationFrame(() => window.scrollTo(0, y));
    }).catch(() => undefined);
  }

  useEffect(() => {
    let cancel = false;
    const cached = cacheRef.current[business];
    setError("");
    setScopeLoad("");
    setLoadedScopes({
      active: Boolean(cached?.active),
      complete: Boolean(cached?.complete),
      closed: Boolean(cached?.closed),
    });
    if (cached?.active) {
      setRows(deskCachedRows(cached));
      setCustomerTitles(titlesRef.current[business] ?? {});
    } else {
      setRows(null);
    }
    void loadScope(business, "active")
      .then((loaded) => {
        if (cancel) return;
        return applyDocAmounts(business, loaded);
      })
      .catch(() => { if (!cancel) { setRows([]); setCustomerTitles({}); setError("The list could not be loaded."); } });
    return () => { cancel = true; };
  }, [applyDocAmounts, business, loadScope]);

  return (
    <WorkspaceFrame current="jobs">
    <div className="min-h-dvh bg-white text-black">
      <div className="flex min-h-dvh flex-col min-[1100px]:hidden">
        <header className="flex items-center justify-between gap-3 border-b border-black px-4 py-3">
          <div>

            <h1 className="text-xl font-semibold">Jobs list</h1>
          </div>
        </header>
        <div className="flex flex-col gap-2 border-b border-black px-4 py-3">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="List controls">
            {(["emoro", "emporo"] as const).map((company) => (
              <button key={company} type="button" aria-pressed={business === company} onClick={() => { setBusiness(company); setMain("all"); }} className={`choice-btn min-h-11 shrink-0 rounded-full border border-black px-3 text-sm font-semibold ${business === company ? "choice-on bg-black text-white" : "bg-white"}`}>
                {company === "emoro" ? "Emoro" : "Emporo"}
              </button>
            ))}
            <select aria-label="Sort" title={deskSortHint} value={sort} onChange={(event) => chooseSort(deskSortChoice(event.target.value))} className="h-11 shrink-0 rounded-full border border-slate-300 bg-white px-3 text-sm">
              {sortChoices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
            </select>
            <label className="min-w-[min(100%,16rem)] flex-1 basis-56">
              <span className="sr-only">Search jobs</span>
              <input value={find} onChange={(event) => setFind(event.target.value)} placeholder="Search address, customer, or number" className="h-11 w-full rounded-full border border-slate-300 px-3 text-sm" />
            </label>
          </div>
          <p className="text-xs leading-snug text-slate-500">{deskSortHint}</p>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Status filters">
            <select aria-label="Status" value={main} onChange={(event) => chooseMain(event.target.value)} className="h-11 max-w-full rounded-full border border-slate-300 bg-white px-3 text-sm">
              {deskListMainChoices(liveRows).map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
            </select>
          </div>
          <ActionHint id="deskStatus" />
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Quick filters">
            {quickChips.map((chip) => {
              const on = quick.includes(chip.id);
              return (
                <button key={chip.id} type="button" aria-pressed={on} onClick={() => setQuick((current) => current.includes(chip.id) ? current.filter((item) => item !== chip.id) : [...current, chip.id])} className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${on ? "choice-btn choice-on border-black bg-black text-white" : "choice-btn border-slate-300 bg-white text-slate-700"}`}>
                  {chip.label}
                  <span className="tabular-nums">{deskQuickCount(openRows, chip.id, today)}</span>
                </button>
              );
            })}
            {testCount > 0 ? <button type="button" aria-pressed={showTest} onClick={() => setShowTest((current) => !current)} className={`choice-btn min-h-11 shrink-0 rounded-full border px-3 text-sm font-semibold ${showTest ? "choice-on border-black bg-black text-white" : "border-slate-300 bg-white"}`}>TEST {testCount}</button> : null}
          </div>
          <ActionHint id="deskQuick" />
        </div>
        <N2HoldNotice value={n2Reviews[business]} business={business} />
        {error ? <p className="px-4 py-3 text-base">{error}</p> : null}
        {note ? <p className="px-4 py-3 text-base">{note}</p> : null}
        {find.trim() && !historyReady ? <p className="px-4 py-2 text-sm text-slate-700">Search is looking at open jobs. <button type="button" className="font-semibold underline" onClick={loadHistory} disabled={historyLoading}>{historyLoading ? "Loading Complete and Closed jobs" : "Load Complete and Closed to search history"}</button></p> : null}
        {rows === null ? <p className="px-4 py-6 text-base">Loading jobs</p> : null}
        {historyLoading && (main === "complete" || main === "closed") ? <p className="px-4 py-6 text-base">{scopeLoad === "closed" || main === "closed" ? "Loading Closed jobs" : "Loading Complete jobs"}</p> : null}
        {rows && liveRows.length === 0 ? <p className="px-4 py-6 text-base">{showTest ? "No TEST jobs for this business." : "No jobs for this business."}</p> : null}
        {rows && liveRows.length > 0 && statusRows.length === 0 && !historyLoading ? <p className="px-4 py-6 text-base">No jobs in this status.</p> : null}
        {statusRows.length > 0 && shown.length === 0 ? <p className="px-4 py-6 text-base">No jobs match these filters.</p> : null}
        <PhoneBoard rows={shown} today={today} customerTitles={customerTitles} />
      </div>
      <div className="hidden min-h-dvh min-[1100px]:flex min-[1100px]:flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-black px-6 py-4">
          <div>

            <h1 className="mt-1 text-2xl font-semibold">Jobs</h1>
          </div>
        </header>
        <div className="flex flex-col gap-2 border-b border-black px-6 py-3">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="List controls">
            {(["emoro", "emporo"] as const).map((company) => (
              <button key={company} type="button" aria-pressed={business === company} onClick={() => { setBusiness(company); setMain("all"); }} className={`choice-btn min-h-11 rounded-full border border-black px-4 text-sm font-semibold ${business === company ? "choice-on bg-black text-white" : "bg-white"}`}>
                {company === "emoro" ? "Emoro" : "Emporo"}
              </button>
            ))}
            <SortPicker sort={sort} choices={sortChoices} onChange={chooseSort} />
            <label className="min-w-[min(100%,18rem)] flex-1 basis-72">
              <span className="sr-only">Search jobs</span>
              <input value={find} onChange={(event) => setFind(event.target.value)} placeholder="Search address, customer, or number" className="h-11 w-full rounded-full border border-slate-300 px-3 text-sm" />
            </label>
          </div>
          <p className="text-xs leading-snug text-slate-500">{deskSortHint}</p>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Status filters">
            {deskListMainChoices(liveRows).map((choice) => (
              <button key={choice.id} type="button" aria-pressed={main === choice.id} onClick={() => chooseMain(choice.id)} className={`choice-btn min-h-11 rounded-full border border-black px-3 text-sm font-semibold ${main === choice.id ? "choice-on bg-black text-white" : "bg-white"}`}>
                {choice.label}
              </button>
            ))}
          </div>
          <ActionHint id="deskStatus" />
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Quick filters">
            {quickChips.map((chip) => {
              const on = quick.includes(chip.id);
              return (
                <button key={chip.id} type="button" aria-pressed={on} onClick={() => setQuick((current) => current.includes(chip.id) ? current.filter((item) => item !== chip.id) : [...current, chip.id])} className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${on ? "choice-btn choice-on border-black bg-black text-white" : "choice-btn border-slate-300 bg-white text-slate-700"}`}>
                  {chip.label}
                  <span className="tabular-nums">{deskQuickCount(openRows, chip.id, today)}</span>
                </button>
              );
            })}
            {quick.length > 0 ? <button type="button" onClick={() => setQuick([])} className="min-h-11 px-2 text-sm font-semibold underline">Clear</button> : null}
            {testCount > 0 ? <button type="button" aria-pressed={showTest} onClick={() => setShowTest((current) => !current)} className={`choice-btn min-h-11 rounded-full border px-3 text-sm font-semibold ${showTest ? "choice-on border-black bg-black text-white" : "border-slate-300 bg-white"}`}>TEST jobs {testCount}</button> : null}
          </div>
          <ActionHint id="deskQuick" />
        </div>
        <N2HoldNotice value={n2Reviews[business]} business={business} />
        {error ? <p className="px-6 py-3 text-base">{error}</p> : null}
        {note ? <p className="px-6 py-3 text-base">{note}</p> : null}
        {find.trim() && !historyReady ? <p className="px-6 py-2 text-sm text-slate-700">Search is looking at open jobs. <button type="button" className="font-semibold underline" onClick={loadHistory} disabled={historyLoading}>{historyLoading ? "Loading Complete and Closed jobs" : "Load Complete and Closed to search history"}</button></p> : null}
        {rows === null ? <p className="px-6 py-6 text-base">Loading jobs</p> : null}
        {historyLoading && (main === "complete" || main === "closed") ? <p className="px-6 py-6 text-base">{scopeLoad === "closed" || main === "closed" ? "Loading Closed jobs" : "Loading Complete jobs"}</p> : null}
        {rows && liveRows.length === 0 ? <p className="px-6 py-6 text-base">{showTest ? "No TEST jobs for this business." : "No jobs for this business."}</p> : null}
        {rows && liveRows.length > 0 && statusRows.length === 0 && !historyLoading ? <p className="px-6 py-6 text-base">No jobs in this status.</p> : null}
        {statusRows.length > 0 && shown.length === 0 ? <p className="px-6 py-6 text-base">No jobs match these filters.</p> : null}
        {shown.length > 0 ? (
          <DeskBoard
            rows={shown}
            openId={openId}
            today={today}
            customerTitles={customerTitles}
            onOpen={(jobId) => setOpenId(jobId)}
            onClose={() => setOpenId("")}
            onStatus={(jobId, status) => patchCachedRows(business, (current) => deskRowsWithStatus(current, jobId, status))}
            onNote={setNote}
            onRefresh={() => { refreshDesk(); }}
            onJobPatch={(jobId, patch) => patchCachedRows(business, (current) => current.map((item) => item.jobId.replace(/-/g, "") === jobId.replace(/-/g, "") ? deskRowShown({ ...item, ...patch, status: patch.status || item.status }) : item))}
            panel={(row) => (
              <div className="flex flex-col gap-4">
                <DeskDetail
                  key={row.jobId}
                  row={row}
                  onNote={setNote}
                  onError={setError}
                  onFenceQuote={markFenceQuote}
                  onRefresh={() => { refreshDesk(); }}
                  onDeleted={(jobId) => {
                    patchCachedRows(business, (current) => deskRowsWithoutJob(current, jobId));
                    setOpenId("");
                    setError("");
                    setNote(deskDeleteDoneLabel);
                    refreshDesk();
                  }}
                />
              </div>
            )}
          />
        ) : null}
      </div>
    </div>
    </WorkspaceFrame>
  );
}

const quoteAction = "inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900 disabled:cursor-default disabled:text-slate-400";
const deleteAction = "inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border border-red-200 bg-white px-3 text-sm font-semibold text-red-800 disabled:cursor-default disabled:text-slate-400";
const quoteGroup = "desk-subgroup";
const deskHeading = "desk-heading";

function SideDocEntry(props: {
  label: string;
  docId: string;
  docUrl: string;
  pdfUrl: string;
  confirmKey: string;
  confirm: string;
  busy: string;
  line: string;
  onAsk: () => void;
  onCancel: () => void;
  onUpdate: () => void;
  create?: ReactNode;
  status?: string;
  decision?: "" | "approve" | "reject";
  decisionLabel?: string;
  onDecision?: (value: "approve" | "reject") => void;
  decisionConfirm?: boolean;
  onDecisionConfirm?: () => void;
}) {
  const created = Boolean(props.docId || props.docUrl);
  return (
    <div className="flex flex-col gap-2 border-t border-slate-100 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="desk-label">{props.label}</p>
          <div className="flex flex-wrap items-center gap-2">
            <p className="desk-value">{created ? (props.status || "Created") : "Not created"}</p>
            {created && props.onDecision ? (
              <select aria-label={props.decisionLabel || "Approved / Rejected"} value={props.decision ?? ""} disabled={Boolean(props.busy)} onChange={(event) => {
                const value = event.target.value;
                if (value !== "approve" && value !== "reject") return;
                props.onDecision?.(value);
              }} className="min-h-11 max-w-xs rounded-xl border border-slate-200 px-3 text-sm text-slate-900">
                <option value="">Not marked</option>
                <option value="approve">Approved</option>
                <option value="reject">Rejected</option>
              </select>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {created && props.pdfUrl ? <a href={props.pdfUrl} className={quoteAction} target="_blank" rel="noopener noreferrer">PDF</a> : null}
          {created ? <a href={props.docUrl || `https://docs.google.com/document/d/${props.docId}`} className={quoteAction} target="_blank" rel="noopener noreferrer">Edit</a> : null}
          {created ? <button type="button" className={quoteAction} onClick={props.onAsk}>Update</button> : null}
          {created ? null : props.create}
        </div>
      </div>
      {props.decisionConfirm ? (
        <div className="flex flex-col gap-1">
          <p>{deskConfirmAsk(props.decisionLabel || "Approved / Rejected")}</p>
          <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
          <button type="button" className={quoteAction} disabled={Boolean(props.busy)} onClick={props.onDecisionConfirm}>{props.busy ? deskBusyLabel : deskConfirmYes}</button>
          <button type="button" className={quoteAction} onClick={props.onCancel}>{deskConfirmNo}</button>
        </div>
      ) : null}
      {props.confirm === props.confirmKey ? (
        <div className="flex flex-col gap-1">
          <p>{deskConfirmAsk("Update")}</p>
          <p className="text-xs text-slate-500">{actionHint("deskUpdate")}</p>
          <button type="button" className={quoteAction} disabled={Boolean(props.busy)} onClick={props.onUpdate}>{props.busy === props.confirmKey ? deskBusyLabel : deskConfirmYes}</button>
          <button type="button" className={quoteAction} onClick={props.onCancel}>{deskConfirmNo}</button>
        </div>
      ) : null}
      {props.line ? <p>{props.line}</p> : null}
    </div>
  );
}

type ListedQuote = { formalPdfVersions?:{id:string;status:string;publishedAt:string;pdfPath:string}[]; pageId: string; quoteId: string; status: string; decisionStatus?: string; source?: string; docId?: string; docUrl?: string; pdfUrl?: string; doc1?: string; doc2?: string; doc1Url?: string; doc2Url?: string; pdf1Url?: string; pdf2Url?: string; moved1?: boolean; moved2?: boolean; aftercareDocId?: string; aftercareDocUrl?: string; aftercarePdfUrl?: string; fenceDocId?: string; fenceDocUrl?: string; fencePdfUrl?: string; fenceFiled?: "" | "approve" | "reject"; fenceQuote?: boolean };
type ListedWarranty = { pageId: string; warrantyId: string };
type ListedInvoice = { id: string; invoiceNumber: string; pdfUrl: string; docId?: string; docUrl?: string; sent?: boolean; paidAt?: string; invoiceType?: string };
type LoadedJob = { title: string; address: string; customer: string; description?: string; vacant: boolean; keyPickupDate: string; keyEmailStatus: string; pmEmail?: string; contacts?: { phone: string }[] };

function DeskDetail({ row, onNote, onError, onRefresh, onFenceQuote, onDeleted }: { row: DeskRow; onNote: (note: string) => void; onError: (error: string) => void; onRefresh: () => void; onFenceQuote?: (jobId: string) => void; onDeleted: (jobId: string) => void }) {
  const [quotes, setQuotes] = useState<ListedQuote[]>([]);
  const [financialReview,setFinancialReview]=useState(false);
  const [financialError,setFinancialError]=useState("");
  const [decision, setDecision] = useState(false);
  const [variation, setVariation] = useState(false);
  const [flourish, setFlourish] = useState(false);
  const [aftercareRun, setAftercareRun] = useState(false);
  const [warranties, setWarranties] = useState<ListedWarranty[]>([]);
  const [confirm, setConfirm] = useState("");
  const [invoices, setInvoices] = useState<ListedInvoice[]>([]);
  const [job, setJob] = useState<LoadedJob | null>(null);
  const [bricks, setBricks] = useState(false);
  const [pmReply, setPmReply] = useState("");
  const [payFor, setPayFor] = useState("");
  const [payOn, setPayOn] = useState("");
  const [payComplete, setPayComplete] = useState(false);
  const [undoFor, setUndoFor] = useState("");
  const [pickup, setPickup] = useState("");
  const [keysOpen, setKeysOpen] = useState(false);
  const keysBodyId = useId();
  const [nativeKey, setNativeKey] = useState(false);
  const [confirmKey, setConfirmKey] = useState(false);
  const [forceKey, setForceKey] = useState(false);
  const [emails, setEmails] = useState<StoredEmail[]>([]);
  const [imported, setImported] = useState("");
  const [quoteImportBusy, setQuoteImportBusy] = useState(false);
  const [quoteImportNote, setQuoteImportNote] = useState("");
  const [flourishNote, setFlourishNote] = useState("");
  const [previewFor, setPreviewFor] = useState("");
  const [paidLine, setPaidLine] = useState<{ id: string; text: string } | null>(null);
  const [invoiceLive, setInvoiceLive] = useState(false);
  const [createEnabled, setCreateEnabled] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [createdInvoice, setCreatedInvoice] = useState<{ docId: string; docUrl: string; pdfUrl: string; invoiceNumber: string } | null>(null);
  const [emailInvoice, setEmailInvoice] = useState<ListedInvoice | null>(null);
  const [quoteText, setQuoteText] = useState("");
  const [quoteAmount, setQuoteAmount] = useState("");
  const [quoteAsk, setQuoteAsk] = useState(false);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteDraftHint, setQuoteDraftHint] = useState(false);
  const [createdQuote, setCreatedQuote] = useState<{ docId: string; docUrl: string; pdfUrl: string } | null>(null);
  const [busy, setBusy] = useState("");
  const [drawerNote, setDrawerNote] = useState("");
  const [line, setLine] = useState<Record<string, string>>({});
  const [fenceDoc, setFenceDoc] = useState<Record<string, string>>({});
  const [listsLoaded, setListsLoaded] = useState(false);
  const [deleteStep, setDeleteStep] = useState<DeskDeleteStep>("idle");

  useEffect(() => {
    let cancel = false;
    void Promise.all([
      postJobs<{ quotes?: ListedQuote[]; decision?: boolean; variation?: boolean; flourish?: boolean; variationFile?: boolean; aftercareRun?: boolean; createEnabled?: boolean; reviewRequired?:boolean }>("/jobs/api/quote", { mode: "quoteList", business: row.business, jobId: row.jobId, title: row.title, address: row.address }),
      postJobs<{ invoices?: ListedInvoice[]; live?: boolean; reviewRequired?:boolean }>("/jobs/api/invoice", { mode: "invoiceList", business: row.business, jobId: row.jobId, title: row.title, address: row.address }),
      postJobs<{ job: LoadedJob; nativeKeyEmail?: boolean }>("/jobs/api/job", { action: "load", business: row.business, jobId: row.jobId }),
    ]).then(async ([quoteList, invoiceList, loaded]) => {
      if (cancel) return;
      const review=quoteList.reviewRequired===true||invoiceList.reviewRequired===true;
      setFinancialReview(review);setFinancialError(Boolean(quoteList.reviewRequired)!==Boolean(invoiceList.reviewRequired)?"Financial ownership changed during loading. Please reload before acting.":"");
      setQuotes(quoteList.quotes ?? []);
      if ((quoteList.quotes ?? []).some((quote) => quote.fenceQuote === true || (Boolean(quote.fenceDocId) && !quote.docId))) onFenceQuote?.(row.jobId);
      setDecision(quoteList.decision === true);
      setVariation(quoteList.variation === true);
      setFlourish(quoteList.flourish === true);
      setAftercareRun(quoteList.aftercareRun === true);
      setCreateEnabled(quoteList.createEnabled === true);
      if (quoteList.aftercareRun === true) {
        void postJobs<{ warranties?: ListedWarranty[] }>("/jobs/api/aftercare", { action: "list", business: row.business, jobId: row.jobId, title: row.title, address: row.address }).then((listed) => { if (!cancel) setWarranties(listed.warranties ?? []); }).catch(() => undefined);
      }
      setInvoices(invoiceList.invoices ?? []);
      setInvoiceLive(invoiceList.live === true);
      setJob(loaded.job);
      setNativeKey(loaded.nativeKeyEmail === true);
      setPickup((loaded.job.keyPickupDate || "").slice(0, 10));
      setListsLoaded(true);
      if(!review){const approval=await postJobs<{show?:boolean;excerpt?:string;autoAccepted?:boolean}>("/jobs/api/quote",{mode:"quoteApproval",business:row.business,jobId:row.jobId,title:row.title,address:row.address,description:row.title,from:row.title,subject:row.title}).catch(()=>null);if(!cancel&&approval){setBricks(approval.autoAccepted===true);setPmReply(approval.show?approval.excerpt||"Accepted":"")}}
    }).catch(() => { if (!cancel){setFinancialError("The financial records could not be verified. No data was changed.");onError("The job detail could not be loaded.")} });
    return () => { cancel = true; };
  }, [onError, onFenceQuote, row.address, row.business, row.jobId, row.title]);

  function say(message: string) {
    onError("");
    setDrawerNote(message);
  }

  function reloadLists() {
    void Promise.all([
      postJobs<{ quotes?: ListedQuote[]; decision?: boolean; variation?: boolean; flourish?: boolean; variationFile?: boolean; aftercareRun?: boolean; createEnabled?: boolean; reviewRequired?:boolean }>("/jobs/api/quote", { mode: "quoteList", business: row.business, jobId: row.jobId, title: row.title, address: row.address }),
      postJobs<{ invoices?: ListedInvoice[]; live?: boolean; reviewRequired?:boolean }>("/jobs/api/invoice", { mode: "invoiceList", business: row.business, jobId: row.jobId, title: row.title, address: row.address }),
    ]).then(([quoteList, invoiceList]) => {
      setFinancialReview(quoteList.reviewRequired===true||invoiceList.reviewRequired===true);setFinancialError(Boolean(quoteList.reviewRequired)!==Boolean(invoiceList.reviewRequired)?"Financial ownership changed during loading. Please reload before acting.":"");
      setQuotes(quoteList.quotes ?? []);
      if ((quoteList.quotes ?? []).some((quote) => quote.fenceQuote === true || (Boolean(quote.fenceDocId) && !quote.docId))) onFenceQuote?.(row.jobId);
      setInvoices(invoiceList.invoices ?? []);
      setInvoiceLive(invoiceList.live === true);
      setCreateEnabled(quoteList.createEnabled === true);
    }).catch(() => setFinancialError("The financial records could not be verified. No data was changed."));
    onRefresh();
  }

  function run(key: string, work: () => Promise<string>) {
    if (busy) return;
    setBusy(key);
    setConfirm("");
    void work().then((message) => {
      setLine((current) => ({ ...current, [key]: message }));
      reloadLists();
    }).catch((reason: unknown) => {
      setLine((current) => ({ ...current, [key]: reason instanceof JobsClientError ? reason.message : "That did not finish." }));
    }).finally(() => setBusy(""));
  }

  if(financialReview||financialError)return <HistoricalFinancialPanel quotes={quotes} invoices={invoices} error={financialError}/>;
  return (
    <div className="flex flex-col text-sm text-slate-900">
      {drawerNote ? <p className="text-sm text-slate-900">{drawerNote}</p> : null}
      <section className="desk-section">
        <h3>
          <button
            type="button"
            aria-expanded={keysOpen}
            aria-controls={keysBodyId}
            aria-label={keysOpen ? "Collapse Keys" : "Expand Keys"}
            onClick={() => setKeysOpen((current) => !current)}
            className="desk-heading inline-flex items-center gap-1"
          >
            Keys
            <span aria-hidden="true">{keysOpen ? "▾" : "▸"}</span>
          </button>
        </h3>
        <div id={keysBodyId} hidden={!keysOpen}>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-3">
          <div>
            <p className="desk-label">Key pickup</p>
            <p className="desk-value">{deskKeyPickup(row) ? (deskShortDate(row.keyPickupOn ?? "") || "Yes") : "—"}</p>
          </div>
          <div>
            <p className="desk-label">Keys returned</p>
            <p className="desk-value">{row.keysReturned ? "Yes" : "—"}</p>
          </div>
          <div>
            <p className="desk-label">Key email</p>
            <p className="desk-value">{row.keyEmailStatus || "—"}</p>
          </div>
        </div>
      {job?.vacant && nativeKey ? (
        <div className="mt-2 flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">Key pickup date<input type="date" value={pickup} onChange={(event) => setPickup(event.target.value)} className="min-h-11 max-w-xs rounded-xl border border-slate-200 px-3 text-sm text-slate-900" /></label>
          <button type="button" className={quoteAction} onClick={() => setConfirmKey(true)}>{keyEmailLabel}</button>
          {confirmKey ? <ActionHint id="keyEmail" /> : null}
          {confirmKey ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm text-slate-900">{keyEmailConfirmText}</p>
              <p className="text-sm text-slate-900">To: {keyMailShownTo({ title: job.title, address: job.address, phones: (job.contacts ?? []).map((contact) => contact.phone), pmEmail: job.pmEmail }) || "no property manager email"}</p>
              {job.keyEmailStatus.trim().toLowerCase() === "sent" ? <label className="flex items-center gap-2 text-sm text-slate-900"><input type="checkbox" checked={forceKey} onChange={(event) => setForceKey(event.target.checked)} />{keyEmailForceText}</label> : null}
              <button type="button" className={quoteAction} onClick={() => void postJobs<{ message?: string }>("/jobs/api/job", { action: "keyEmail", business: row.business, jobId: row.jobId, pickupDate: pickup, confirm: true, force: forceKey }).then((result) => { say(result.message || "Key email sent."); setConfirmKey(false); setJob({ ...job, keyEmailStatus: "sent" }); }).catch(() => onError("The key email was not sent."))}>Confirm</button>
              <button type="button" className={quoteAction} onClick={() => setConfirmKey(false)}>Cancel</button>
            </div>
          ) : null}
          <p className="text-sm text-slate-900">Key email: {job.keyEmailStatus || "none"}</p>
        </div>
      ) : null}
        </div>
      </section>
      <section className="desk-section">
      <h3 className={deskHeading}>Quote</h3>
      <div className="mt-2 flex flex-col gap-3">
      {!listsLoaded && row.quote ? (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-slate-500">{row.quote.number || "Quote"}</p>
          <p className="text-sm text-slate-900">{deskMoney(row.quote.amountInc ?? "") || row.quote.amountNote || "Amount missing"}</p>
        </div>
      ) : null}
      {listsLoaded && quotes.length === 0 && !row.quote ? <p className="text-sm text-slate-500">No quote on this job.</p> : null}
      {quotes.filter((quote) => quote.source !== "flourish").map((quote) => {
        const fenceQuote = quote.fenceQuote === true || (Boolean(quote.fenceDocId) && !quote.docId) || row.quote?.fenceQuote === true;
        const quoteStatus = fenceQuoteStatusShown(quote.status || "draft", fenceQuote);
        return (
        <div key={quote.pageId} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="desk-value">{quoteStatus}</p>
            {decision && quote.source === "formal" ? (
              <select aria-label="Accepted / Rejected" value={quoteDecisionMark(quote.status)} disabled={Boolean(busy)} onChange={(event) => {
                const value = event.target.value;
                if (value !== "approve" && value !== "reject") return;
                setConfirm(`dec:${quote.pageId}:${value}`);
              }} className="min-h-11 max-w-xs rounded-xl border border-slate-200 px-3 text-sm text-slate-900">
                <option value="">Not marked</option>
                <option value="approve">Accepted</option>
                <option value="reject">Rejected</option>
              </select>
            ) : null}
          </div>
          {confirm === `dec:${quote.pageId}:approve` || confirm === `dec:${quote.pageId}:reject` ? (
            <div className="flex flex-col gap-1">
              <p>{deskConfirmAsk("Accepted / Rejected")}</p>
              <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
              <ActionHint id="quoteAccept" />
              <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => {
                const value = confirm.endsWith("reject") ? "reject" : "approve";
                run(`dec:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteDecision", decision: value, business: row.business, jobId: row.jobId, pageId: quote.pageId, title: row.title, address: row.address }).then((result) => result.message));
              }}>{busy === `dec:${quote.pageId}` ? deskBusyLabel : deskConfirmYes}</button>
              <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
            </div>
          ) : null}
          {line[`dec:${quote.pageId}`] ? <p>{line[`dec:${quote.pageId}`]}</p> : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="desk-label">Quote</p>
              <p className="desk-value">{quote.quoteId || "Quote"} · {quoteStatus}</p>
              {row.quote && row.quote.number === quote.quoteId && row.quote.amountInc ? <p className="desk-amount text-sm text-slate-900">{deskMoney(row.quote.amountInc)} inc GST</p> : row.quote?.amountNote ? <p className="desk-amount text-sm text-slate-900">{row.quote.amountNote}</p> : null}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <FormalArchiveLinks versions={quote.formalPdfVersions} onRefresh={reloadLists}/>
              {quote.pdfUrl ? <a href={quote.pdfUrl} className={quoteAction} target="_blank" rel="noopener noreferrer">PDF</a> : null}
              {fenceQuote ? null : quote.docUrl || quote.docId ? <a href={quote.docUrl || `https://docs.google.com/document/d/${quote.docId}`} className={quoteAction} target="_blank" rel="noopener noreferrer">Edit</a> : <p className="text-sm text-slate-900">Not created</p>}
              {!fenceQuote && quote.docId ? <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === `qu:${quote.pageId}` ? "" : `qu:${quote.pageId}`)}>Update</button> : null}
            </div>
          </div>
          {confirm === `qu:${quote.pageId}` ? (
            <div className="flex flex-col gap-1">
              <p>{deskConfirmAsk("Update")}</p>
              <p className="text-xs text-slate-500">{actionHint("deskUpdate")}</p>
              <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run(`qu:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteRefresh", business: row.business, jobId: row.jobId, title: row.title, address: row.address, docId: quote.docId, pageId: quote.pageId, number: quote.quoteId }).then((result) => result.message))}>{busy === `qu:${quote.pageId}` ? deskBusyLabel : deskConfirmYes}</button>
              <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
            </div>
          ) : null}
          {line[`qu:${quote.pageId}`] ? <p>{line[`qu:${quote.pageId}`]}</p> : null}
          {quote.quoteId && showsQuotePdfCheck(row.title, row.address) && !(decision && quote.source === "formal") ? (
            quote.status === "accepted" ? (
              <div>
                {confirm === `undo:${quote.pageId}` ? (
                  <div className="flex flex-col gap-1">
                    <p>{deskConfirmAsk("Undo acceptance")}</p>
                    <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
                    <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run(`undo:${quote.pageId}`, () => postJobs("/jobs/api/quote", { mode: "quoteUndo", business: row.business, jobId: row.jobId, title: row.title, address: row.address, number: quote.quoteId }).then(() => "Acceptance removed."))}>{busy === `undo:${quote.pageId}` ? deskBusyLabel : deskConfirmYes}</button>
                    <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                  </div>
                ) : null}
                {line[`undo:${quote.pageId}`] ? <p>{line[`undo:${quote.pageId}`]}</p> : null}
                {confirm === `undo:${quote.pageId}` ? <ActionHint id="quoteUndo" /> : null}
              </div>
            ) : (
              <div>
                <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === `acc:${quote.pageId}` ? "" : `acc:${quote.pageId}`)}>Mark accepted</button>
                {confirm === `acc:${quote.pageId}` ? (
                  <div className="flex flex-col gap-1">
                    <p>{deskConfirmAsk("Mark accepted")}</p>
                    <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
                    <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run(`acc:${quote.pageId}`, () => postJobs<{ message?: string }>("/jobs/api/quote", { mode: "quoteAccept", business: row.business, jobId: row.jobId, title: row.title, address: row.address, number: quote.quoteId }).then((result) => result.message || "Saved as accepted."))}>{busy === `acc:${quote.pageId}` ? deskBusyLabel : deskConfirmYes}</button>
                    <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                  </div>
                ) : null}
                {line[`acc:${quote.pageId}`] ? <p>{line[`acc:${quote.pageId}`]}</p> : null}
                {confirm === `acc:${quote.pageId}` ? <ActionHint id="quoteAccept" /> : null}
              </div>
            )
          ) : null}
          {quote.quoteId && showsQuotePdfCheck(row.title, row.address) && quote.status === "draft" && confirm === `sent:${quote.pageId}` ? (
            <div>
              {confirm === `sent:${quote.pageId}` ? (
                <div className="flex flex-col gap-1">
                  <p>{deskConfirmAsk("Mark sent")}</p>
                  <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
                  <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run(`sent:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteMarkSent", business: row.business, jobId: row.jobId, title: row.title, address: row.address, number: quote.quoteId }).then((result) => result.message))}>{busy === `sent:${quote.pageId}` ? deskBusyLabel : deskConfirmYes}</button>
                  <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                </div>
              ) : null}
              {line[`sent:${quote.pageId}`] ? <p>{line[`sent:${quote.pageId}`]}</p> : null}
              {confirm === `sent:${quote.pageId}` ? <ActionHint id="quoteMarkSent" /> : null}
            </div>
          ) : null}
        </div>
        );
      })}
      {bricks ? (
        <div>
          <p>Accepted automatically from B+A email</p>
          <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === "ba" ? "" : "ba")}>Undo</button>
          {confirm === "ba" ? (
            <div className="flex flex-col gap-1">
              <p>{deskConfirmAsk("Undo")}</p>
              <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
              <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run("ba", () => postJobs("/jobs/api/quote", { mode: "quoteUndoBa", business: row.business, jobId: row.jobId, title: row.title, address: row.address }).then(() => { setBricks(false); return "Automatic acceptance removed."; }))}>{busy === "ba" ? deskBusyLabel : deskConfirmYes}</button>
              <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
            </div>
          ) : null}
          {line.ba ? <p>{line.ba}</p> : null}
        </div>
      ) : null}
      {pmReply ? (
        <div>
          <p>The property manager replied: {pmReply}</p>
          <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === "pm" ? "" : "pm")}>Accepted</button>
          {confirm === "pm" ? (
            <div className="flex flex-col gap-1">
              <p>{deskConfirmAsk("Accepted")}</p>
              <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
              <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run("pm", () => postJobs("/jobs/api/quote", { mode: "quoteAccept", business: row.business, jobId: row.jobId, title: row.title, address: row.address }).then(() => { setPmReply(""); return "Quote marked accepted."; }))}>{busy === "pm" ? deskBusyLabel : deskConfirmYes}</button>
              <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
            </div>
          ) : null}
          {line.pm ? <p>{line.pm}</p> : null}
          {confirm === "pm" ? <ActionHint id="quoteAccept" /> : null}
        </div>
      ) : null}
      <p className={quoteGroup}>Create or import</p>
      {listsLoaded&&job&&!quoteBusy&&!quoteAsk ? <a href={quoteWorkspaceHref({business:row.business,jobId:row.jobId,title:job.title||row.title,address:job.address||row.address,customer:job.customer,description:job.description})} target="_blank" rel="noopener noreferrer" className="flex min-h-11 w-fit items-center justify-center rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white">Open Quote workspace</a>:<p className="text-xs text-slate-500">{quoteBusy||quoteAsk?"Finish or cancel the quick quote first.":"Loading verified quote context…"}</p>}
      <p className="text-xs text-slate-500">Open the shared quote editor with pricing and preview. Nothing is created just by opening it.</p>
      <details open={quoteAsk||quoteBusy||Boolean(quoteText.trim()||quoteAmount.trim()||createdQuote)}>
        <summary className="desk-subgroup cursor-pointer">Quick quote (legacy)</summary>
        <div className="mt-2 flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">Description<textarea value={quoteText} onChange={(event) => { setQuoteText(event.target.value); setQuoteDraftHint(false); }} rows={4} className="rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" /></label>
        <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">Amount ex GST<input value={quoteAmount} onChange={(event) => setQuoteAmount(event.target.value)} inputMode="decimal" className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm text-slate-900" /></label>
        <button type="button" className={quoteAction} disabled={quoteBusy || (!quoteText.trim() && !job?.description)} onClick={() => {
          setQuoteBusy(true);
          void postJobs<{ sections: { serviceOverview?: string; workItems?: { title?: string; desc?: string }[] } }>("/jobs/api/quote", { mode: "quoteDraft", business: row.business, jobId: row.jobId, title: row.title, address: row.address, kind: "rough", pricing: "one", brief: [quoteText.trim(), withoutScreenshotNote(job?.description ?? "")].filter(Boolean).join("\n\n") }).then((result) => {
            const filled = quoteDescriptionFromDraft(result.sections);
            if (filled) setQuoteText(filled);
            setQuoteDraftHint(true);
          }).catch((reason: unknown) => setLine((current) => ({ ...current, quote: reason instanceof JobsClientError ? reason.message : "The draft was not written." }))).finally(() => setQuoteBusy(false));
        }}>{quoteBusy ? deskBusyLabel : "Draft with AI"}</button>
        {!quoteText.trim() ? <p className="text-xs text-slate-500">{actionHint("quoteDraftNeed")}</p> : null}
        {quoteDraftHint ? <p className="text-xs text-slate-500">{actionHint("quoteDraftDone")}</p> : null}
        {quoteAsk ? (
          <div className="flex flex-col gap-2">
            <p>{deskConfirmAsk("Create formal quote")}</p>
            <p className="text-xs text-slate-500">{actionHint("deskQuote")}</p>
            <button type="button" className={quoteAction} disabled={quoteBusy} onClick={() => {
              setQuoteBusy(true);
              void postJobs<{ docId?: string; docUrl: string }>("/jobs/api/quote", { mode: "quoteCreate", business: row.business, jobId: row.jobId, title: row.title, address: row.address, customer: job?.customer ?? "", pricing: "one", amount: quoteAmount, sections: { serviceOverview: quoteText.trim(), workItems: [], materials: "", notes: [`Total ex GST ${quoteAmount}`] } }).then((result) => {
                setCreatedQuote({ docId: result.docId ?? "", docUrl: result.docUrl, pdfUrl: "" });
                setQuoteAsk(false);
                setLine((current) => ({ ...current, quote: "The Google Doc is ready. Nothing was sent." }));
                reloadLists();
              }).catch((reason: unknown) => setLine((current) => ({ ...current, quote: reason instanceof JobsClientError ? reason.message : "The quote was not created." }))).finally(() => setQuoteBusy(false));
            }}>{quoteBusy ? deskBusyLabel : deskConfirmYes}</button>
            <button type="button" className={quoteAction} onClick={() => setQuoteAsk(false)}>{deskConfirmNo}</button>
          </div>
        ) : (
          <button type="button" className={quoteAction} disabled={!createEnabled || !quoteText.trim() || !amountsReady("one", { one: quoteAmount, a: "", b: "" })} onClick={() => setQuoteAsk(true)}>Create formal quote</button>
        )}
        {quoteAskGap({ description: quoteText, amount: quoteAmount, amountOk: amountsReady("one", { one: quoteAmount, a: "", b: "" }), createEnabled, formal: true }) ? <p className="text-xs text-slate-500">{actionHint(({ text: "quoteNeedText", amount: "quoteNeedAmount", bad: "quoteBadAmount", off: "quoteCreateOff" } as const)[quoteAskGap({ description: quoteText, amount: quoteAmount, amountOk: amountsReady("one", { one: quoteAmount, a: "", b: "" }), createEnabled, formal: true }) as "text" | "amount" | "bad" | "off"])}</p> : null}
        {line.quote ? <p>{line.quote}</p> : null}
        {createdQuote?.docUrl && !quotes.some((quote) => quote.docId === createdQuote.docId || quote.docUrl === createdQuote.docUrl) ? <a href={createdQuote.docUrl} className={quoteAction} target="_blank" rel="noopener noreferrer">Edit doc</a> : null}
        </div>
      </details>
      <div className="flex flex-col gap-2">
        <button type="button" className={quoteAction} disabled={quoteImportBusy} onClick={() => {
          setQuoteImportBusy(true);
          setQuoteImportNote("");
          setEmails([]);
          setImported("");
          void postJobs<{ emails: StoredEmail[] }>("/jobs/api/quote", { mode: "quoteEmails", business: row.business, jobId: row.jobId, title: row.title, address: row.address, description: job?.description ?? "" }).then((listed) => {
            setEmails(listed.emails);
            setQuoteImportNote(listed.emails.length === 0 ? quoteImportEmptyLabel : "");
          }).catch(() => setQuoteImportNote("The email could not be read.")).finally(() => setQuoteImportBusy(false));
        }}>Import quote from email</button>
        {imported ? <ActionHint id="quoteImport" /> : null}
        {quoteImportBusy ? <p className="text-sm text-slate-500">{deskBusyLabel}</p> : null}
        {quoteImportNote ? <p className="text-sm text-slate-900">{quoteImportNote}</p> : null}
        {emails.map((email) => (
          <button key={email.id} type="button" className={quoteAction} onClick={() => {
            setQuoteImportNote("");
            void postJobs<{ quote: { text: string } }>("/jobs/api/quote", { mode: "quoteImport", business: row.business, jobId: row.jobId, title: row.title, address: row.address, email: email.body }).then((split) => setImported(split.quote.text)).catch(() => setQuoteImportNote("The email could not be read."));
          }}>{email.subject || email.id}</button>
        ))}
        {imported ? (
          <div className="flex flex-col gap-2">
            <p className="whitespace-pre-wrap text-sm text-slate-900">{imported}</p>
            <button type="button" className={quoteAction} onClick={() => void postJobs("/jobs/api/quote", { mode: "quoteImportSave", business: row.business, jobId: row.jobId, title: row.title, address: row.address, email: imported }).then(() => { setImported(""); setQuoteImportNote("Quote saved from the email. Nothing was sent."); }).catch(() => setQuoteImportNote("The quote was not saved."))}>Confirm and save</button>
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <p className={quoteGroup}>Flourish</p>
        {quotes.filter((quote) => quote.source === "flourish").map((quote) => (
          <SideDocEntry key={quote.pageId} label={quote.quoteId || "Flourish"} docId={quote.docId ?? ""} docUrl={quote.docUrl ?? ""} pdfUrl={quote.pdfUrl ?? ""} confirmKey={`side:flourish:${quote.pageId}`} confirm={confirm} busy={busy} line={line[`side:flourish:${quote.pageId}`] ?? ""} onAsk={() => setConfirm(confirm === `side:flourish:${quote.pageId}` ? "" : `side:flourish:${quote.pageId}`)} onCancel={() => setConfirm("")} onUpdate={() => run(`side:flourish:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteDocRefresh", confirm: true, kind: "flourish", business: row.business, jobId: row.jobId, title: row.title, address: row.address, docId: quote.docId, pageId: quote.pageId, number: quote.quoteId }).then((result) => result.message))} />
        ))}
        {quotes.some((quote) => quote.source === "flourish") ? null : (
          <>
            <p className="text-sm text-slate-900">Not created</p>
            <p className="text-sm text-slate-900">PDF not created</p>
          </>
        )}
        {flourish && !quotes.some((quote) => quote.source === "flourish") ? <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === "flourish" ? "" : "flourish")}>Flourish quote</button> : null}
        {confirm === "flourish" ? <ActionHint id={row.test ? "flourishQuote" : "flourishQuoteReal"} /> : null}
        {confirm === "flourish" ? <button type="button" className={quoteAction} onClick={() => void postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteFlourish", confirm: true, business: row.business, jobId: row.jobId, title: row.title, address: row.address }).then((result) => { setFlourishNote(result.message); setConfirm(""); reloadLists(); }).catch(() => setFlourishNote("The Flourish quote was not copied."))}>Confirm Flourish quote</button> : null}
        {flourishNote ? <p className="text-sm text-slate-900">{flourishNote}</p> : null}
      </div>
      {quotes.map((quote) => (
        <div key={`${quote.pageId}-more`} className="flex flex-col gap-2">
          {quote.source === "formal" ? (
            <div className="flex flex-col gap-2">
              <p className={quoteGroup}>Variation</p>
              <SideDocEntry label="Variation 1" docId={quote.doc1 ?? ""} docUrl={quote.doc1Url ?? ""} pdfUrl={quote.pdf1Url ?? ""} status={variationDecisionMark("variation1", quote.decisionStatus || quote.status, quote.moved1 === true) === "approve" ? "Approved" : variationDecisionMark("variation1", quote.decisionStatus || quote.status, quote.moved1 === true) === "reject" ? "Rejected" : (quote.pdf1Url ? "Pending approved" : "Created")} decision={variationDecisionMark("variation1", quote.decisionStatus || quote.status, quote.moved1 === true)} decisionLabel="Variation 1 Approved / Rejected" onDecision={(value) => setConfirm(`vdec1:${quote.pageId}:${value}`)} decisionConfirm={confirm === `vdec1:${quote.pageId}:approve` || confirm === `vdec1:${quote.pageId}:reject`} onDecisionConfirm={() => run(`vdec1:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteVariation", action: confirm.endsWith("reject") ? "reject1" : "move1", business: row.business, jobId: row.jobId, pageId: quote.pageId, title: row.title, address: row.address, confirm: true }).then((result) => result.message))} confirmKey={`side:v1:${quote.pageId}`} confirm={confirm} busy={busy} line={line[`side:v1:${quote.pageId}`] || line[`vdec1:${quote.pageId}`] || ""} onAsk={() => setConfirm(confirm === `side:v1:${quote.pageId}` ? "" : `side:v1:${quote.pageId}`)} onCancel={() => setConfirm("")} onUpdate={() => run(`side:v1:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteDocRefresh", confirm: true, kind: "variation1", business: row.business, jobId: row.jobId, title: row.title, address: row.address, docId: quote.doc1, pageId: quote.pageId, number: quote.quoteId }).then((result) => result.message))} create={variation ? <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === `var1:${quote.pageId}` ? "" : `var1:${quote.pageId}`)}>Create Variation 1</button> : null} />
              <SideDocEntry label="Variation 2" docId={quote.doc2 ?? ""} docUrl={quote.doc2Url ?? ""} pdfUrl={quote.pdf2Url ?? ""} status={variationDecisionMark("variation2", quote.decisionStatus || quote.status, quote.moved2 === true) === "approve" ? "Approved" : variationDecisionMark("variation2", quote.decisionStatus || quote.status, quote.moved2 === true) === "reject" ? "Rejected" : (quote.pdf2Url ? "Pending approved" : "Created")} decision={variationDecisionMark("variation2", quote.decisionStatus || quote.status, quote.moved2 === true)} decisionLabel="Variation 2 Approved / Rejected" onDecision={(value) => setConfirm(`vdec2:${quote.pageId}:${value}`)} decisionConfirm={confirm === `vdec2:${quote.pageId}:approve` || confirm === `vdec2:${quote.pageId}:reject`} onDecisionConfirm={() => run(`vdec2:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteVariation", action: confirm.endsWith("reject") ? "reject2" : "move2", business: row.business, jobId: row.jobId, pageId: quote.pageId, title: row.title, address: row.address, confirm: true }).then((result) => result.message))} confirmKey={`side:v2:${quote.pageId}`} confirm={confirm} busy={busy} line={line[`side:v2:${quote.pageId}`] || line[`vdec2:${quote.pageId}`] || ""} onAsk={() => setConfirm(confirm === `side:v2:${quote.pageId}` ? "" : `side:v2:${quote.pageId}`)} onCancel={() => setConfirm("")} onUpdate={() => run(`side:v2:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteDocRefresh", confirm: true, kind: "variation2", business: row.business, jobId: row.jobId, title: row.title, address: row.address, docId: quote.doc2, pageId: quote.pageId, number: quote.quoteId }).then((result) => result.message))} create={variation && quote.doc1 ? <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === `var2:${quote.pageId}` ? "" : `var2:${quote.pageId}`)}>Create Variation 2</button> : null} />
              {row.business === "emoro" ? <SideDocEntry label="Fence" docId={quote.fenceDocId || fenceDoc[quote.pageId] || ""} docUrl={quote.fenceDocUrl || (fenceDoc[quote.pageId] ? `https://docs.google.com/document/d/${fenceDoc[quote.pageId]}` : "")} pdfUrl={quote.fencePdfUrl ?? ""} status={fenceDecisionMark(quote.decisionStatus || quote.status, quote.fenceFiled ?? "") === "approve" ? "Approved" : fenceDecisionMark(quote.decisionStatus || quote.status, quote.fenceFiled ?? "") === "reject" ? "Rejected" : (quote.fencePdfUrl ? "Pending approved" : "Created")} decision={fenceDecisionMark(quote.decisionStatus || quote.status, quote.fenceFiled ?? "")} decisionLabel="Fence Approved / Rejected" onDecision={(value) => setConfirm(`fdec:${quote.pageId}:${value}`)} decisionConfirm={confirm === `fdec:${quote.pageId}:approve` || confirm === `fdec:${quote.pageId}:reject`} onDecisionConfirm={() => run(`fdec:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteVariation", action: confirm.endsWith("reject") ? "rejectFence" : "moveFence", business: row.business, jobId: row.jobId, pageId: quote.pageId, title: row.title, address: row.address, confirm: true }).then((result) => result.message))} confirmKey={`side:fence:${quote.pageId}`} confirm={confirm} busy={busy} line={line[`side:fence:${quote.pageId}`] || line[`fdec:${quote.pageId}`] || ""} onAsk={() => setConfirm(confirm === `side:fence:${quote.pageId}` ? "" : `side:fence:${quote.pageId}`)} onCancel={() => setConfirm("")} onUpdate={() => run(`side:fence:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteDocRefresh", confirm: true, kind: "fence", business: row.business, jobId: row.jobId, title: row.title, address: row.address, docId: quote.fenceDocId || fenceDoc[quote.pageId], pageId: quote.pageId, number: quote.quoteId }).then((result) => result.message))} create={variation ? <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === `fence-ask:${quote.pageId}` ? "" : `fence-ask:${quote.pageId}`)}>Fence</button> : null} /> : null}
              {confirm === `var1:${quote.pageId}` || confirm === `var2:${quote.pageId}` ? (
                <div className="flex flex-col gap-1">
                  <p>{deskConfirmAsk(confirm.startsWith("var2:") ? "Create Variation 2" : "Create Variation 1")}</p>
                  <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
                  <ActionHint id="quoteVariation" />
                  <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run(`var:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteVariation", action: confirm.startsWith("var2:") ? "copy2" : "copy1", business: row.business, jobId: row.jobId, pageId: quote.pageId, title: row.title, address: row.address }).then((result) => result.message))}>{busy === `var:${quote.pageId}` ? deskBusyLabel : deskConfirmYes}</button>
                  <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                </div>
              ) : null}
              {line[`var:${quote.pageId}`] ? <p>{line[`var:${quote.pageId}`]}</p> : null}
              {confirm === `fence-ask:${quote.pageId}` ? (
                <div className="flex flex-col gap-1">
                  <p>{deskConfirmAsk("Fence")}</p>
                  <p className="text-xs text-slate-500">{actionHint("deskConfirm")}</p>
                  <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => {
                    if (busy) return;
                    setBusy(`fence:${quote.pageId}`);
                    void postJobs<{ message: string; changed?: boolean; docId?: string }>("/jobs/api/quote", { mode: "quoteVariation", action: "fence", business: row.business, jobId: row.jobId, pageId: quote.pageId, title: row.title, address: row.address }).then((result) => {
                      setLine((current) => ({ ...current, [`fence:${quote.pageId}`]: result.message }));
                      setConfirm("");
                      if (result.docId && result.changed === false) setFenceDoc((current) => ({ ...current, [quote.pageId]: result.docId || "" }));
                      else reloadLists();
                    }).catch(() => setLine((current) => ({ ...current, [`fence:${quote.pageId}`]: "The variation was not filed." }))).finally(() => setBusy(""));
                  }}>{busy === `fence:${quote.pageId}` ? deskBusyLabel : deskConfirmYes}</button>
                  <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                </div>
              ) : null}
              {line[`fence:${quote.pageId}`] ? <p>{line[`fence:${quote.pageId}`]}</p> : null}
            </div>
          ) : null}
          {quote.source === "formal" ? (
            <div className="flex flex-col gap-2">
              <p className={quoteGroup}>Aftercare</p>
              <SideDocEntry label="Aftercare" docId={quote.aftercareDocId ?? ""} docUrl={quote.aftercareDocUrl ?? ""} pdfUrl={quote.aftercarePdfUrl ?? ""} confirmKey={`side:aftercare:${quote.pageId}`} confirm={confirm} busy={busy} line={line[`side:aftercare:${quote.pageId}`] ?? ""} onAsk={() => setConfirm(confirm === `side:aftercare:${quote.pageId}` ? "" : `side:aftercare:${quote.pageId}`)} onCancel={() => setConfirm("")} onUpdate={() => run(`side:aftercare:${quote.pageId}`, () => postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteDocRefresh", confirm: true, kind: "aftercare", business: row.business, jobId: row.jobId, title: row.title, address: row.address, docId: quote.aftercareDocId, pageId: quote.pageId, number: quote.quoteId }).then((result) => result.message))} create={aftercareRun ? <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === `aq:${quote.pageId}` ? "" : `aq:${quote.pageId}`)}>Aftercare quote</button> : null} />
              {aftercareRun && confirm === `aq:${quote.pageId}` ? <ActionHint id={row.test ? "aftercareQuote" : "aftercareQuoteReal"} /> : null}
              {aftercareRun && confirm === `aq:${quote.pageId}` ? <button type="button" className={quoteAction} onClick={() => void postJobs<{ message: string }>("/jobs/api/aftercare", { action: "quote", confirm: true, business: row.business, jobId: row.jobId, pageId: quote.pageId, quoteId: quote.quoteId, address: row.address, title: row.title, issueDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()) }).then((result) => { say(result.message); setConfirm(""); }).catch(() => onError("The aftercare quote was not copied."))}>Confirm aftercare quote</button> : null}
              {aftercareRun && confirm === `as:${quote.pageId}` ? <ActionHint id={row.test ? "aftercareSend" : "aftercareSendReal"} /> : null}
              {aftercareRun && confirm === `as:${quote.pageId}` ? <button type="button" className={quoteAction} onClick={() => void postJobs<{ message: string }>("/jobs/api/aftercare", { action: "quoteSend", confirm: true, business: row.business, jobId: row.jobId, pageId: quote.pageId, quoteId: quote.quoteId, address: row.address, title: row.title }).then((result) => { say(result.message); setConfirm(""); }).catch(() => onError("The aftercare PDF was not saved."))}>Confirm aftercare PDF</button> : null}
              {aftercareRun && confirm === `am:${quote.pageId}` ? <ActionHint id={row.test ? "aftercareMove" : "aftercareMoveReal"} /> : null}
              {aftercareRun && confirm === `am:${quote.pageId}` ? <button type="button" className={quoteAction} onClick={() => void postJobs<{ message: string }>("/jobs/api/aftercare", { action: "quoteMove", confirm: true, business: row.business, jobId: row.jobId, pageId: quote.pageId, quoteId: quote.quoteId, address: row.address, title: row.title }).then((result) => { say(result.message); setConfirm(""); }).catch(() => onError("The aftercare PDF was not filed."))}>Confirm file aftercare</button> : null}
            </div>
          ) : null}
        </div>
      ))}
      {aftercareRun ? warranties.map((warranty) => (
        <div key={warranty.pageId} className="flex flex-col gap-2">
          <p className="text-sm text-slate-900">{warranty.warrantyId || "Aftercare"}</p>
          <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === `ticket:${warranty.pageId}` ? "" : `ticket:${warranty.pageId}`)}>Aftercare ticket</button>
          {confirm === `ticket:${warranty.pageId}` ? <ActionHint id={row.test ? "aftercareTicket" : "aftercareTicketReal"} /> : null}
          {confirm === `ticket:${warranty.pageId}` ? <button type="button" className={quoteAction} onClick={() => void postJobs<{ message: string }>("/jobs/api/aftercare", { action: "ticket", confirm: true, business: row.business, jobId: row.jobId, pageId: warranty.pageId, address: row.address, title: row.title }).then((result) => { say(result.message); setConfirm(""); }).catch(() => onError("The aftercare ticket was not copied."))}>Confirm ticket</button> : null}
          <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === `ts:${warranty.pageId}` ? "" : `ts:${warranty.pageId}`)}>Ticket PDF</button>
          {confirm === `ts:${warranty.pageId}` ? <ActionHint id={row.test ? "aftercareTicketSend" : "aftercareTicketSendReal"} /> : null}
          {confirm === `ts:${warranty.pageId}` ? <button type="button" className={quoteAction} onClick={() => void postJobs<{ message: string }>("/jobs/api/aftercare", { action: "ticketSend", confirm: true, business: row.business, jobId: row.jobId, pageId: warranty.pageId, address: row.address, title: row.title }).then((result) => { say(result.message); setConfirm(""); }).catch(() => onError("The ticket PDF was not saved."))}>Confirm ticket PDF</button> : null}
          <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === `ex:${warranty.pageId}` ? "" : `ex:${warranty.pageId}`)}>Mark expired</button>
          {confirm === `ex:${warranty.pageId}` ? <ActionHint id={row.test ? "aftercareExpire" : "aftercareExpireReal"} /> : null}
          {confirm === `ex:${warranty.pageId}` ? <button type="button" className={quoteAction} onClick={() => void postJobs<{ message: string }>("/jobs/api/aftercare", { action: "expire", confirm: true, business: row.business, jobId: row.jobId, pageId: warranty.pageId, address: row.address, title: row.title }).then((result) => { say(result.message); setConfirm(""); }).catch(() => onError("The aftercare ticket was not expired."))}>Confirm expired</button> : null}
        </div>
      )) : null}
      </div>
      </section>
      <section className="desk-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className={deskHeading}>Tax Invoice</h3>
        <button type="button" className="choice-on min-h-11 rounded-xl bg-black px-4 text-sm font-semibold text-white disabled:opacity-40" disabled={!listsLoaded || Boolean(busy)} onClick={() => { setInvoiceOpen(true); setCreatedInvoice(null); }}>Create Tax Invoice</button>
      </div>
      <div className="mt-2 flex flex-col gap-3">
      {listsLoaded && invoices.length === 0 ? <p className="text-sm text-slate-500">No invoice on this job.</p> : null}
      {invoices.map((invoice) => (
        <div key={invoice.id} className="flex flex-col gap-2 border-t border-slate-100 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="desk-label">{invoice.invoiceNumber || "Invoice"}</p>
              <p className="desk-value">{invoice.paidAt ? "Paid" : (invoice.sent ? "Sent" : "Draft")}</p>
              {(() => { const listed = row.invoices.find((item) => item.pageId === invoice.id || item.number === invoice.invoiceNumber); const amount = listed ? (deskMoney(listed.amountInc ?? "") || listed.amountNote || "") : ""; return amount ? <p className="desk-amount text-sm text-slate-900">{amount}{listed?.amountInc ? " inc GST" : ""}</p> : null; })()}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {invoice.pdfUrl ? <a href={invoice.pdfUrl} className={quoteAction} target="_blank" rel="noopener noreferrer">PDF</a> : null}
              {invoice.docUrl || invoice.docId ? <a href={invoice.docUrl || `https://docs.google.com/document/d/${invoice.docId}`} className={quoteAction} target="_blank" rel="noopener noreferrer">Edit</a> : <p className="text-sm text-slate-900">Not created</p>}
              {invoice.docId ? <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === `iu:${invoice.id}` ? "" : `iu:${invoice.id}`)}>Update</button> : null}
            </div>
          </div>
          {confirm === `iu:${invoice.id}` ? (
            <div className="flex flex-col gap-1">
              <p>{deskConfirmAsk("Update")}</p>
              <p className="text-xs text-slate-500">{actionHint("deskUpdate")}</p>
              <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run(`iu:${invoice.id}`, () => postJobs<{ message: string }>("/jobs/api/invoice", { mode: "invoiceRefresh", business: row.business, jobId: row.jobId, title: row.title, address: row.address, docId: invoice.docId, number: invoice.invoiceNumber }).then((result) => result.message))}>{busy === `iu:${invoice.id}` ? deskBusyLabel : deskConfirmYes}</button>
              <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
            </div>
          ) : null}
          {line[`iu:${invoice.id}`] ? <p>{line[`iu:${invoice.id}`]}</p> : null}
          {paidLine?.id === invoice.id ? <p>{paidLine.text}</p> : null}
          {payFor === invoice.id ? (
            <div className="flex flex-col gap-2">
              <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">Paid date<input type="date" value={payOn} onChange={(event) => setPayOn(event.target.value)} className="min-h-11 max-w-xs rounded-xl border border-slate-200 px-3 text-sm text-slate-900" /></label>
              {invoiceCompleteTick(invoice.invoiceType ?? "") ? <label className="flex items-center gap-2"><input type="checkbox" checked={payComplete} onChange={(event) => setPayComplete(event.target.checked)} />Mark the platform job Complete</label> : null}
              {invoicePaidJobStatus(invoice.invoiceType ?? "", false) ? <p>The platform job will be set to {invoicePaidJobStatus(invoice.invoiceType ?? "", false)}.</p> : null}
              <p>Move this PDF from Recently to Received?</p>
              <button type="button" className={quoteAction} disabled={!confirmedInvoicePaidDate(payOn)} onClick={() => void postJobs<{ message: string }>("/jobs/api/invoice", { mode: "invoicePaid", business: row.business, jobId: row.jobId, title: row.title, address: row.address, number: invoice.invoiceNumber, paidOn: payOn, completeJob: payComplete, confirm: true }).then((result) => { say(result.message); setPaidLine({ id: invoice.id, text: result.message }); setPayFor(""); setInvoices((current) => current.map((item) => item.id === invoice.id ? { ...item, paidAt: payOn } : item)); }).catch((reason: unknown) => onError(reason instanceof JobsClientError ? reason.message : "The invoice was not marked paid."))}>Confirm paid</button>
              <button type="button" className={quoteAction} onClick={() => setPayFor("")}>Back</button>
            </div>
          ) : null}
          {previewFor === invoice.id ? <ActionHint id="invoiceReminder" /> : null}
          {previewFor === invoice.id ? <ReminderLetter business={row.business} number={invoice.invoiceNumber} address={row.address} pdfUrl={invoice.pdfUrl} /> : null}
          {undoFor === invoice.id ? (
            <div className="flex flex-col gap-2">
              <p>Move this PDF back to Recently and show Sent again?</p>
              <button type="button" className={quoteAction} onClick={() => void postJobs<{ message: string }>("/jobs/api/invoice", { mode: "invoiceUndoPaid", business: row.business, jobId: row.jobId, title: row.title, address: row.address, number: invoice.invoiceNumber, confirm: true }).then((result) => { say(result.message); setPaidLine({ id: invoice.id, text: result.message }); setUndoFor(""); setInvoices((current) => current.map((item) => item.id === invoice.id ? { ...item, paidAt: "" } : item)); }).catch((reason: unknown) => onError(reason instanceof JobsClientError ? reason.message : "Paid was not removed."))}>Confirm undo</button>
              <ActionHint id="invoiceUndoPaid" />
              <button type="button" className={quoteAction} onClick={() => setUndoFor("")}>Back</button>
            </div>
          ) : null}
        </div>
      ))}
        {invoiceOpen ? (
          <InvoiceWorkspaceDialog business={row.business} address={row.address || row.title} testJob={row.test} onClose={() => setInvoiceOpen(false)}>
            {(stateChanged, requestClose) => <InvoiceWizard
              business={row.business}
              jobId={row.jobId}
              clientName={job?.customer || row.title}
              address={row.address || row.title}
              pmEmail={job?.pmEmail}
              testJob={row.test}
              liveInvoice={invoiceLive && !row.test}
              fresh
              draftKey={invoiceDeskDraftKey}
              hideEmail
              inWorkspace
              onWorkspaceState={stateChanged}
              showFinal={jobHasInstalment(invoices.map((invoice) => invoice.invoiceType ?? ""))}
              onBack={requestClose}
              onDone={() => { setInvoiceOpen(false); reloadLists(); }}
              onCreated={(created) => { setCreatedInvoice(created); reloadLists(); }}
            />}
          </InvoiceWorkspaceDialog>
        ) : null}
        {createdInvoice && !invoices.some((invoice) => invoice.invoiceNumber === createdInvoice.invoiceNumber) ? (
          <div className="flex flex-col gap-1">
            {createdInvoice.docUrl || createdInvoice.docId ? <a href={createdInvoice.docUrl || `https://docs.google.com/document/d/${createdInvoice.docId}`} className={quoteAction} target="_blank" rel="noopener noreferrer">Edit doc</a> : null}
            {createdInvoice.pdfUrl ? <a href={createdInvoice.pdfUrl} className={quoteAction} target="_blank" rel="noopener noreferrer">PDF</a> : null}
            {createdInvoice.docId ? <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === "created-pdf" ? "" : "created-pdf")}>Update PDF</button> : null}
            {confirm === "created-pdf" ? (
              <div className="flex flex-col gap-1">
                <p>{deskConfirmAsk("Update PDF")}</p>
                <p className="text-xs text-slate-500">{actionHint("deskUpdate")}</p>
                <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => run("created-pdf", () => postJobs<{ message: string; pdfUrl?: string }>("/jobs/api/invoice", { mode: "invoiceRefresh", business: row.business, jobId: row.jobId, title: row.title, address: row.address, docId: createdInvoice.docId, number: createdInvoice.invoiceNumber }).then((result) => { setCreatedInvoice((current) => current ? { ...current, pdfUrl: result.pdfUrl || current.pdfUrl } : current); return result.message; }))}>{busy === "created-pdf" ? deskBusyLabel : deskConfirmYes}</button>
                <button type="button" className={quoteAction} onClick={() => setConfirm("")}>{deskConfirmNo}</button>
              </div>
            ) : null}
            {createdInvoice.pdfUrl ? <button type="button" className={quoteAction} onClick={() => setEmailInvoice({ id: createdInvoice.invoiceNumber, invoiceNumber: createdInvoice.invoiceNumber, pdfUrl: createdInvoice.pdfUrl, docId: createdInvoice.docId, docUrl: createdInvoice.docUrl })}>Prepare email</button> : null}
            {line["created-pdf"] ? <p>{line["created-pdf"]}</p> : null}
          </div>
        ) : null}
        {emailInvoice ? (
          <InvoiceEmailReview
            business={row.business}
            jobId={row.jobId}
            title={row.title}
            address={row.address}
            testJob={row.test}
            invoiceNumber={emailInvoice.invoiceNumber}
            pdfUrl={emailInvoice.pdfUrl}
            greetingName={job?.customer || row.tenantName || ""}
            invoiceType={emailInvoice.invoiceType ?? ""}
            pmEmail={job?.pmEmail}
            tone="desk"
            onBack={() => setEmailInvoice(null)}
            onSent={() => { setEmailInvoice(null); reloadLists(); }}
          />
        ) : null}
      </div>
      </section>
      <details className="desk-section">
        <summary className="desk-heading cursor-pointer">More actions</summary>
        <div className="mt-2 flex flex-col gap-3">
      <div className="flex flex-col gap-2">
        <a href={`/jobs/new?from=${encodeURIComponent(row.jobId)}&business=${row.business}`} target="_blank" rel="noopener noreferrer" className={quoteAction}>{copyJobLabel}</a>
        {quotes.filter((quote) => quote.source === "formal").map((quote) => (
          <div key={`more-${quote.pageId}`} className="flex flex-col gap-2">
            {quote.quoteId && showsQuotePdfCheck(row.title, row.address) && quote.status === "draft" ? <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === `sent:${quote.pageId}` ? "" : `sent:${quote.pageId}`)}>Mark sent</button> : null}
            {quote.quoteId && showsQuotePdfCheck(row.title, row.address) && quote.status === "accepted" ? <button type="button" className={quoteAction} disabled={Boolean(busy)} onClick={() => setConfirm(confirm === `undo:${quote.pageId}` ? "" : `undo:${quote.pageId}`)}>Undo acceptance</button> : null}
            {aftercareRun && quote.aftercareDocId && !quote.aftercarePdfUrl ? <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === `as:${quote.pageId}` ? "" : `as:${quote.pageId}`)}>Aftercare PDF</button> : null}
            {aftercareRun && quote.aftercarePdfUrl ? <button type="button" className={quoteAction} onClick={() => setConfirm(confirm === `am:${quote.pageId}` ? "" : `am:${quote.pageId}`)}>File aftercare</button> : null}
          </div>
        ))}
        {invoices.map((invoice) => (
          <div key={`more-${invoice.id}`} className="flex flex-wrap gap-2">
            {invoice.pdfUrl ? <button type="button" className={quoteAction} onClick={() => setEmailInvoice(invoice)}>Prepare email</button> : null}
            {invoice.sent && invoice.pdfUrl && !invoice.paidAt ? <button type="button" className={quoteAction} onClick={() => { setPayFor(invoice.id); setUndoFor(""); setPayComplete(false); setPayOn(""); }}>Mark as paid</button> : null}
            {invoice.invoiceType === "final" || invoice.invoiceType === "general" ? <button type="button" className={quoteAction} onClick={() => setPreviewFor((current) => current === invoice.id ? "" : invoice.id)}>Reminder preview</button> : null}
            {invoice.paidAt ? <button type="button" className={quoteAction} onClick={() => { setUndoFor(invoice.id); setPayFor(""); }}>Undo paid</button> : null}
          </div>
        ))}
        {deleteStep === "idle" ? (
          <button type="button" className={deleteAction} disabled={Boolean(busy)} onClick={() => setDeleteStep(deskDeleteAfterClick(deleteStep))}>{deskDeleteLabel}</button>
        ) : (
          <div className="flex flex-col gap-1">
            <p>{deskDeleteAsk(row.address, row.title)}</p>
            <p className="text-xs text-slate-500">{actionHint("deskDelete")}</p>
            <button type="button" className={deleteAction} disabled={deleteStep === "deleting" || Boolean(busy)} onClick={() => {
              const next = deskDeleteAfterConfirm(deleteStep);
              if (next !== "deleting") return;
              setDeleteStep(next);
              setBusy("delete");
              onError("");
              void postJobs<{ message?: string }>("/jobs/api/job-delete", { business: row.business, jobId: row.jobId, confirm: true }).then((result) => {
                onDeleted(row.jobId);
                onNote(result.message || deskDeleteDoneLabel);
              }).catch((reason: unknown) => {
                setDeleteStep("confirm");
                onError(reason instanceof JobsClientError ? reason.message : "The job could not be deleted.");
              }).finally(() => setBusy(""));
            }}>{deleteStep === "deleting" || busy === "delete" ? deskDeleteBusyLabel : deskDeleteConfirmLabel}</button>
            <button type="button" className={quoteAction} disabled={deleteStep === "deleting"} onClick={() => setDeleteStep(deskDeleteAfterCancel())}>{deskDeleteCancelLabel}</button>
          </div>
        )}
      </div>
        </div>
      </details>
    </div>
  );
}

function ReminderLetter({ business, number, address, pdfUrl }: { business: Business; number: string; address: string; pdfUrl: string }) {
  const mail = reminderEmail({ business, number, address });
  return (
    <div className="flex max-w-xl flex-col gap-2">
      <p>Subject: {mail.subject}</p>
      {pdfUrl ? <a href={pdfUrl} className={quoteAction} target="_blank" rel="noopener noreferrer">Invoice PDF</a> : null}
      <textarea readOnly value={mail.text} rows={12} className="rounded-xl border border-slate-200 px-3 py-3 text-sm text-slate-900" />
    </div>
  );
}
