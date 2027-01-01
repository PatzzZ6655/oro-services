"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {useSearchParams} from "next/navigation";
import Link from "next/link";
import { jobWorkspaceHref } from "@/lib/jobs-app/job-workspace-route";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { WorkspaceFrame } from "@/components/jobs/desk-nav";
import { InvoiceEmailReview } from "@/components/jobs/invoice-email";
import { actionHint, deskBusyLabel, deskConfirmAsk, deskConfirmNo, deskConfirmYes } from "@/lib/job-action-hints";
import { deskShortDate } from "@/lib/jobs-app/desk-list";
import { amountShown, invoiceMoneySummary } from "@/lib/jobs-app/notion-money";
import { statusDisplayLabel } from "@/lib/jobs-app/status-display";
import { amountFillHint, amountFillMaxRounds, shouldContinueAmountFill } from "@/lib/jobs-app/doc-amount-fill";
import { docListChips, docListMatchesSearch, docListRefreshJob, invoiceListActions, docRowsNewestFirst, type DocListBusiness, type DocListKind, type DocListRow } from "@/lib/jobs-app/doc-list";
import { quoteRowsInWorkScope, type ScopedDocRow } from "@/lib/jobs-app/quote-list-work-scope";
import { isDepartStyleTestJob } from "@/lib/jobs-app/depart-test-job";
import { confirmedInvoicePaidDate, invoiceCompleteTick, invoicePaidJobStatus } from "@/lib/platform/billing/invoice-paid";
import { invoiceStatusChoices, invoiceStatusIsPaid, invoiceStatusJobStatus } from "@/lib/jobs-app/invoice-status";

export function DocList({ kind }: { kind: DocListKind }) {
  const brand = useSearchParams().get("business");
  const [business, setBusiness] = useState<DocListBusiness>(brand === "emporo" || brand === "all" ? brand : "emoro");
  const [rows, setRows] = useState<ScopedDocRow[] | null>(null);
  const [chip, setChip] = useState("all");
  const [query, setQuery] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [fillNote, setFillNote] = useState("");
  const title = kind === "quote" ? "Quotes" : "Tax Invoices";

  async function fillMissingAmounts(startRemaining: number, cancelled: () => boolean) {
    let remaining = startRemaining;
    let rounds = 0;
    if (remaining <= 0 || cancelled()) {
      if (!cancelled()) setFillNote("");
      return;
    }
    setFillNote(amountFillHint(remaining));
    while (remaining > 0 && rounds < amountFillMaxRounds && !cancelled()) {
      const previousRemaining = remaining;
      rounds += 1;
      try {
        const filled = await postJobs<{ rows: ScopedDocRow[]; remaining?: number }>("/jobs/api/docs", { kind, business, fill: true });
        if (cancelled()) return;
        setRows(filled.rows);
        remaining = filled.remaining ?? 0;
        setFillNote(amountFillHint(remaining));
        if (!shouldContinueAmountFill({ remaining, previousRemaining, roundsCompleted: rounds, cancelled: cancelled() })) break;
      } catch {
        break;
      }
    }
    if (!cancelled()) setFillNote("");
  }

  function load() {
    setError("");
    setFillNote("");
    return postJobs<{ rows: ScopedDocRow[]; remaining?: number }>("/jobs/api/docs", { kind, business })
      .then((result) => {
        setRows(result.rows);
        return fillMissingAmounts(result.remaining ?? 0, () => false);
      })
      .catch(() => { setRows([]); setError("The list could not be loaded."); setFillNote(""); });
  }

  useEffect(() => {
    let cancel = false;
    setRows(null);
    setChip("all");
    setShowHistory(false);
    setFillNote("");
    postJobs<{ rows: ScopedDocRow[]; remaining?: number }>("/jobs/api/docs", { kind, business })
      .then((result) => {
        if (cancel) return;
        setRows(result.rows);
        return fillMissingAmounts(result.remaining ?? 0, () => cancel);
      })
      .catch(() => { if (!cancel) { setRows([]); setError("The list could not be loaded."); setFillNote(""); } });
    return () => { cancel = true; };
  }, [kind, business]);

  const historyCount = kind === "quote" ? (rows ?? []).filter(row=>row.quoteJobScope==="history").length : 0;
  const scopedRows = useMemo(() => kind === "quote" ? quoteRowsInWorkScope(rows ?? [], showHistory, query) : rows ?? [], [kind, rows, showHistory, query]);
  const chips = rows === null ? [] : docListChips(scopedRows);
  const shown = useMemo(() => {
    const filtered = scopedRows.filter((row) => (chip === "all" || row.chip === chip) && docListMatchesSearch(row, query));
    return docRowsNewestFirst(filtered);
  }, [scopedRows, chip, query]);
  const changeSearch = (value: string) => {
    if(value.trim()&&!query.trim())setChip("all");
    setQuery(value);
  };
  const historyToggle = kind === "quote" && historyCount > 0 ? query.trim() ?
    <span className="shrink-0 self-center text-xs text-slate-500">Search includes history</span> :
    <button type="button" aria-pressed={showHistory} onClick={()=>{setShowHistory(!showHistory);setChip("all");}} className={`choice-btn min-h-11 shrink-0 rounded-full border px-3 text-sm font-semibold ${showHistory?"choice-on border-black bg-black text-white":"border-slate-300 bg-white text-slate-700"}`}>
      {showHistory?"Hide history":`Show history (${historyCount})`}
    </button> : null;
  const duplicateNumbers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of rows ?? []) {
      const key = `${row.business}:${row.number.trim().toLowerCase()}`;
      if (!row.number.trim()) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [rows]);

  return (
    <WorkspaceFrame current={kind === "quote" ? "quotes" : "invoices"}>
    <div className="min-h-dvh bg-white text-black">
      <div className="flex min-h-dvh flex-col min-[1100px]:hidden">
        <header className="border-b border-black px-4 py-3">

          <h1 className="text-xl font-semibold">{title}</h1>
          {kind === "invoice" ? <a href={business === "all" ? "/jobs/list" : `/jobs/list?business=${business}`} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline">Create from work order</a> : null}
        </header>
        <div className="flex gap-2 overflow-x-auto border-b border-black px-4 py-3" role="group" aria-label="Filters">
          {(["emoro", "emporo", "all"] as const).map((company) => (
            <button key={company} type="button" aria-pressed={business === company} onClick={() => setBusiness(company)} className={`choice-btn min-h-11 shrink-0 rounded-full border border-black px-3 text-sm font-semibold ${business === company ? "choice-on bg-black text-white" : "bg-white"}`}>
              {company === "all" ? "All" : company === "emoro" ? "Emoro" : "Emporo"}
            </button>
          ))}
          <input value={query} onChange={(event) => changeSearch(event.target.value)} placeholder="Number, address, or amount" aria-label="Search" className="h-11 min-w-40 shrink-0 rounded-full border border-slate-300 px-3 text-sm" />
          {historyToggle}
          {chips.map((choice) => (
            <button key={choice.id} type="button" aria-pressed={chip === choice.id} onClick={() => setChip(choice.id)} className={`choice-btn inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${chip === choice.id ? "choice-on border-black bg-black text-white" : "border-slate-300 bg-white text-slate-700"}`}>
              {statusDisplayLabel(choice.label) || choice.label}
              <span className="tabular-nums">{choice.count}</span>
            </button>
          ))}
        </div>
        {error ? <p className="px-4 py-3 text-base">{error}</p> : null}
        {fillNote ? <p className="px-4 py-2 text-sm text-slate-500">{fillNote}</p> : null}
        {rows === null ? <p className="px-4 py-6 text-base">Loading</p> : null}
        {rows && rows.length === 0 ? <p className="px-4 py-6 text-base">No {kind === "quote" ? "quotes" : "tax invoices"} for this company.</p> : null}
        {rows && rows.length > 0 && shown.length === 0 ? <p className="px-4 py-6 text-base">No rows match this search.</p> : null}
        <ul className="flex flex-col gap-3 px-4 py-4">
          {shown.map((row) => (
            <li key={`${row.business}:${row.id}`} className="rounded-2xl border border-slate-200 px-4 py-3">
              <DocumentJobLink row={row} className="text-base font-semibold underline">{row.number || "—"}</DocumentJobLink>
              <p className="mt-1 break-words text-sm">{row.address || "—"}</p>
              {row.kind === "invoice" ? <InvoiceStatusControl key={`${row.id}:${row.status}`} row={row} duplicate={(duplicateNumbers.get(`${row.business}:${row.number.trim().toLowerCase()}`) ?? 0) > 1} onNote={setNote} onError={setError} onRefresh={() => void load()} /> : <p className="mt-1 text-sm">{statusDisplayLabel(row.chip) || row.chip}</p>}
              {row.quoteJobScope === "history" ? <p className="text-xs text-slate-500">Historical job</p> : row.quoteJobScope === "unverified" ? <p className="text-xs text-amber-800">Job status unverified</p> : null}
              <p className="mt-1 text-sm font-semibold tabular-nums">{amountShown(row.amountInc, row.amountEx, row.amountNote)}</p>
              {row.dueOn ? <p className="mt-1 text-sm">Due {deskShortDate(row.dueOn)}</p> : null}
              {(duplicateNumbers.get(`${row.business}:${row.number.trim().toLowerCase()}`) ?? 0) > 1 ? <p className="mt-1 text-xs font-semibold text-amber-800">Same number on another row</p> : null}
              <div className="mt-2 flex flex-wrap gap-3 text-sm font-semibold">
                <DocumentJobLink row={row} className="underline">Job</DocumentJobLink>
                {row.pdfUrl ? <a href={row.pdfUrl} target="_blank" rel="noopener noreferrer" className="underline">PDF</a> : <span className="font-medium text-slate-500">No PDF</span>}
              </div>
            </li>
          ))}
        </ul>
      </div>
      <div className="hidden min-h-dvh min-[1100px]:flex min-[1100px]:flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-black px-6 py-4">
          <div>

            <h1 className="mt-1 text-2xl font-semibold">{title}</h1>
            {kind === "invoice" ? <a href={business === "all" ? "/jobs/list" : `/jobs/list?business=${business}`} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold underline">Create from work order</a> : null}
          </div>
          <div className="flex gap-2" role="group" aria-label="Business">
            {(["emoro", "emporo", "all"] as const).map((company) => (
              <button key={company} type="button" aria-pressed={business === company} onClick={() => setBusiness(company)} className={`choice-btn min-h-11 rounded-full border border-black px-4 text-sm font-semibold ${business === company ? "choice-on bg-black text-white" : "bg-white"}`}>
                {company === "all" ? "All" : company === "emoro" ? "Emoro" : "Emporo"}
              </button>
            ))}
          </div>
        </header>
        <div className="flex flex-col gap-3 border-b border-black px-6 py-3">
          <label className="flex max-w-md flex-col gap-1 text-sm">
            Search
            <input value={query} onChange={(event) => changeSearch(event.target.value)} placeholder="Number, address, or amount" className="h-11 rounded-xl border border-slate-300 px-3 text-sm" />
          </label>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Status">
            {historyToggle}
            {rows === null ? <p className="text-sm text-slate-500">Loading</p> : chips.map((choice) => (
              <button key={choice.id} type="button" aria-pressed={chip === choice.id} onClick={() => setChip(choice.id)} className={`choice-btn inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold ${chip === choice.id ? "choice-on border-black bg-black text-white" : "border-slate-300 bg-white text-slate-700"}`}>
                {statusDisplayLabel(choice.label) || choice.label}
                <span className="tabular-nums">{choice.count}</span>
              </button>
            ))}
          </div>
        </div>
        {kind === "invoice" && rows && rows.length > 0 ? (
          <p className="px-6 py-3 text-sm">
            Unpaid {invoiceMoneySummary(rows).unpaid}. Overdue {invoiceMoneySummary(rows).overdue}. {invoiceMoneySummary(rows).missing} left out because the amount is missing.
          </p>
        ) : null}
        {error ? <p className="px-6 py-3 text-base">{error}</p> : null}
        {note ? <p className="px-6 py-3 text-base">{note}</p> : null}
        {fillNote ? <p className="px-6 py-2 text-sm text-slate-500">{fillNote}</p> : null}
        {rows === null ? <p className="px-6 py-6 text-base">Loading quotes and invoices</p> : null}
        {rows && rows.length === 0 ? <p className="px-6 py-6 text-base">No {kind === "quote" ? "quotes" : "tax invoices"} for this company.</p> : null}
        {rows && rows.length > 0 && shown.length === 0 ? <p className="px-6 py-6 text-base">No rows match this search.</p> : null}
        {shown.length > 0 ? (
          <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
            <table className="min-w-max border-separate border-spacing-0 text-left">
              <thead>
                <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-2">Number</th>
                  <th className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-2">Address</th>
                  <th className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-2">Status</th>
                  <th className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-2 text-right">Amount<span className="mt-0.5 block font-medium normal-case tracking-normal text-slate-400">inc GST</span></th>
                  <th className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-2">Due</th>
                  <th className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-2">Links</th>
                  {kind === "invoice" ? <th className="sticky top-0 border-b border-slate-200 bg-slate-50 px-3 py-2">Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <DocListTableRow key={`${row.business}:${row.id}`} row={row} duplicate={(duplicateNumbers.get(`${row.business}:${row.number.trim().toLowerCase()}`) ?? 0) > 1} onNote={setNote} onError={setError} onRefresh={() => void load()} />
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </div>
    </WorkspaceFrame>
  );
}

function InvoiceStatusControl({ row, duplicate = false, onNote, onError, onRefresh }: { row: DocListRow; duplicate?: boolean; onNote: (text: string) => void; onError: (text: string) => void; onRefresh: () => void }) {
  const [choice, setChoice] = useState(row.status);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [completeJob, setCompleteJob] = useState(false);
  const [paidOn, setPaidOn] = useState("");
  const needsPaidDate = invoiceStatusIsPaid(choice);
  const actions = invoiceListActions(row, duplicate);
  const choices = invoiceStatusChoices(row.business, row.invoiceType, row.status);
  const nextJob = invoiceStatusJobStatus(row.invoiceType, choice, completeJob);

  function apply() {
    if (!actions.identified || busy || (needsPaidDate && !confirmedInvoicePaidDate(paidOn))) return;
    setBusy(true);
    setFeedback("");
    onError("");
    void postJobs<{ message: string }>("/jobs/api/invoice", {
      mode: "invoiceStatus",
      confirm: true,
      business: row.business,
      jobId: row.jobId,
      title: row.title,
      address: row.address,
      pageId: row.id,
      number: row.number,
      type: row.invoiceType,
      status: choice,
      currentStatus: row.status,
      completeJob,
      paidOn: needsPaidDate ? paidOn : "",
    }).then((result) => {
      setFeedback(result.message);
      onNote(result.message);
      setConfirm(false);
      onRefresh();
    }).catch((reason: unknown) => {
      const message = reason instanceof JobsClientError ? reason.message : "The invoice status was not changed.";
      setFeedback(message);
      onError(message);
    }).finally(() => setBusy(false));
  }

  if (!actions.identified) return <p className="text-sm text-amber-800">Review required · {row.status || "Draft"}</p>;
  if (invoiceStatusIsPaid(row.status) || row.paidAt.trim()) return <p className="text-sm font-semibold">{row.status || "Paid"}</p>;

  return (
    <div className="flex min-w-48 flex-col gap-1">
      <select
        aria-label={`Status for ${row.number || "invoice"}`}
        value={choice}
        disabled={busy}
        onChange={(event) => {
          const next = event.target.value;
          setChoice(next);
          setFeedback("");
          setCompleteJob(false);
          setPaidOn("");
          setConfirm(next !== row.status);
        }}
        className="min-h-11 rounded-xl border border-slate-300 bg-white px-2 text-sm"
      >
        {choices.map((status) => <option key={status} value={status}>{status}</option>)}
      </select>
      {confirm ? (
        <div className="flex flex-col gap-1">
          <p>{deskConfirmAsk("Change invoice status")}</p>
          <p className="text-xs text-neutral-500">{actionHint("statusSave")}</p>
          {needsPaidDate ? <label className="flex flex-col gap-1">Actual paid date<input type="date" value={paidOn} onChange={event => setPaidOn(event.target.value)} className="min-h-11 rounded-xl border border-slate-300 px-3" /></label> : null}
          {invoiceStatusIsPaid(choice) && invoiceCompleteTick(row.invoiceType) ? (
            <label className="flex items-center gap-2"><input type="checkbox" checked={completeJob} onChange={(event) => setCompleteJob(event.target.checked)} />Mark the platform job Complete</label>
          ) : null}
          {nextJob ? <p>The platform job will be set to {statusDisplayLabel(nextJob) || nextJob}.</p> : <p>The job status stays as it is.</p>}
          <button type="button" className="w-fit underline" disabled={busy || (needsPaidDate && !confirmedInvoicePaidDate(paidOn))} onClick={() => apply()}>{busy ? deskBusyLabel : deskConfirmYes}</button>
          <button type="button" className="w-fit underline" onClick={() => { setChoice(row.status); setConfirm(false); }}>{deskConfirmNo}</button>
        </div>
      ) : null}
      {feedback ? <p>{feedback}</p> : null}
    </div>
  );
}

function DocumentJobLink({row,className,children}:{row:ScopedDocRow;className:string;children:ReactNode}) {
  const href = jobWorkspaceHref(row.jobId,row.business,row.kind === "quote" ? "quotes" : "invoices");
  return href ? <Link href={href} className={className}>{children}</Link> : <span title="Job link unavailable" className="text-neutral-500">{children}</span>;
}

function DocListTableRow({ row, duplicate, onNote, onError, onRefresh }: { row: ScopedDocRow; duplicate: boolean; onNote: (text: string) => void; onError: (text: string) => void; onRefresh: () => void }) {
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState("");
  const [feedback, setFeedback] = useState("");
  const [payOn, setPayOn] = useState("");
  const [payComplete, setPayComplete] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const testJob = isDepartStyleTestJob({ title: row.title, address: row.address });
  const actions = invoiceListActions(row, duplicate);

  function run(id: string, work: () => Promise<string>) {
    setBusy(id);
    setFeedback("");
    onError("");
    void work().then((message) => {
      setFeedback(message);
      onNote(message);
      setConfirm("");
      onRefresh();
    }).catch((reason: unknown) => {
      const message = reason instanceof JobsClientError ? reason.message : "That action did not finish.";
      setFeedback(message);
      onError(message);
    }).finally(() => setBusy(""));
  }

  return (
    <tr className="align-top">
      <td className="border-b border-slate-200 px-3 py-3 text-sm font-semibold">
        <DocumentJobLink row={row} className="underline">{row.number || "—"}</DocumentJobLink>
        {row.business === "emporo" ? <span className="mt-1 block text-xs font-medium text-slate-500">Emporo</span> : <span className="mt-1 block text-xs font-medium text-slate-500">Emoro</span>}
        {duplicate ? <span className="mt-1 block text-xs font-semibold text-amber-800">Same number on another row</span> : null}
      </td>
      <td className="border-b border-slate-200 px-3 py-3 text-sm">
        <DocumentJobLink row={row} className="underline">{row.address || "—"}</DocumentJobLink>
      </td>
      <td className="border-b border-slate-200 px-3 py-3 text-sm">{row.kind === "invoice" ? <InvoiceStatusControl key={`${row.id}:${row.status}`} row={row} duplicate={duplicate} onNote={onNote} onError={onError} onRefresh={onRefresh} /> : <>{statusDisplayLabel(row.chip) || row.chip}{row.status && statusDisplayLabel(row.status) !== statusDisplayLabel(row.chip) ? <span className="mt-1 block text-xs text-slate-500">{statusDisplayLabel(row.status)}</span> : null}{row.quoteJobScope === "history" ? <span className="mt-1 block text-xs text-slate-500">Historical job</span> : row.quoteJobScope === "unverified" ? <span className="mt-1 block text-xs text-amber-800">Job status unverified</span> : null}</>}</td>
      <td className="border-b border-slate-200 px-3 py-2 text-right text-sm font-semibold tabular-nums">{amountShown(row.amountInc, row.amountEx, row.amountNote)}</td>
      <td className="border-b border-slate-200 px-3 py-2 text-sm">{deskShortDate(row.dueOn) || "No due date"}</td>
      <td className="border-b border-slate-200 px-3 py-3 text-sm">
        <div className="flex flex-col gap-1">
          <DocumentJobLink row={row} className="font-semibold underline">Job</DocumentJobLink>
          {row.pdfUrl ? <a href={row.pdfUrl} target="_blank" rel="noopener noreferrer" className="font-semibold underline">PDF</a> : <span className="text-slate-500">No PDF</span>}
          {row.docId ? (
            <details>
              <summary className="cursor-pointer font-semibold">More</summary>
              <a href={`https://docs.google.com/document/d/${row.docId}`} target="_blank" rel="noopener noreferrer" className="mt-1 block font-semibold underline">Edit</a>
              <button type="button" className="mt-1 w-fit font-semibold underline" onClick={() => setConfirm(confirm === "update" ? "" : "update")}>Update</button>
              {confirm === "update" ? (
                <div className="mt-1 flex flex-col gap-1">
                  <p>{deskConfirmAsk("Update")}</p>
                  <p className="text-xs text-neutral-500">{actionHint("deskUpdate")}</p>
                  <button type="button" className="w-fit underline" disabled={Boolean(busy)} onClick={() => run("update", () => {
                    const job = docListRefreshJob(row);
                    if (row.kind === "invoice") {
                      return postJobs<{ message: string }>("/jobs/api/invoice", { mode: "invoiceRefresh", business: row.business, jobId: row.jobId, title: job.title, address: job.address, docId: row.docId, number: row.number }).then((result) => result.message);
                    }
                    return postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteRefresh", business: row.business, jobId: row.jobId, title: job.title, address: job.address, docId: row.docId, pageId: row.id, number: row.number }).then((result) => result.message);
                  })}>{busy === "update" ? deskBusyLabel : deskConfirmYes}</button>
                  <button type="button" className="w-fit underline" onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                </div>
              ) : null}
            </details>
          ) : null}
          {feedback ? <p className="mt-1">{feedback}</p> : null}
        </div>
      </td>
      {row.kind === "invoice" ? (
        <td className="border-b border-slate-200 px-3 py-3 text-sm">
          <div className="flex flex-col gap-2">
            {actions.markOutside ? (
              <div>
                <button type="button" className="w-fit rounded-full border border-amber-700 bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-950" onClick={() => setConfirm(confirm === "outside" ? "" : "outside")}>Mark as sent (sent outside system)</button>
                {confirm === "outside" ? (
                  <div className="mt-1 flex flex-col gap-1">
                    <p>{deskConfirmAsk("Mark as sent (sent outside system)")}</p>
                    <p className="text-xs text-neutral-500">{actionHint("invoiceOutside")}</p>
                    <button type="button" className="w-fit underline" disabled={Boolean(busy)} onClick={() => run("outside", () => postJobs<{ message: string }>("/jobs/api/invoice", { mode: "invoiceMarkOutside", business: row.business, jobId: row.jobId, title: row.title, address: row.address, number: row.number, type: row.invoiceType, pdfUrl: row.pdfUrl, confirm: true }).then((result) => result.message))}>{busy === "outside" ? deskBusyLabel : deskConfirmYes}</button>
                    <button type="button" className="w-fit underline" onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {actions.markPaid ? (
              <div>
                <button type="button" className="w-fit rounded-full border border-amber-700 bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-950" onClick={() => { setConfirm(confirm === "paid" ? "" : "paid"); setPayOn(""); setPayComplete(false); }}>Mark as paid</button>
                {confirm === "paid" ? (
                  <div className="mt-1 flex flex-col gap-1">
                    <p>{deskConfirmAsk("Mark as paid")}</p>
                    <p className="text-xs text-neutral-500">{actionHint("invoicePaid")}</p>
                    <label className="flex flex-col gap-1">Paid date<input type="date" value={payOn} onChange={(event) => setPayOn(event.target.value)} className="min-h-11 max-w-xs rounded-xl border border-black px-3" /></label>
                    {invoiceCompleteTick(row.invoiceType) ? <label className="flex items-center gap-2"><input type="checkbox" checked={payComplete} onChange={(event) => setPayComplete(event.target.checked)} />Mark the platform job Complete</label> : null}
                    {invoicePaidJobStatus(row.invoiceType, false) ? <p>The platform job will be set to {statusDisplayLabel(invoicePaidJobStatus(row.invoiceType, false) ?? "")}.</p> : null}
                    <button type="button" className="w-fit underline" disabled={Boolean(busy) || !confirmedInvoicePaidDate(payOn)} onClick={() => run("paid", () => postJobs<{ message: string }>("/jobs/api/invoice", { mode: "invoicePaid", business: row.business, jobId: row.jobId, title: row.title, address: row.address, number: row.number, paidOn: payOn, completeJob: payComplete, confirm: true }).then((result) => result.message))}>{busy === "paid" ? deskBusyLabel : deskConfirmYes}</button>
                    <button type="button" className="w-fit underline" onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {actions.undoPaid ? (
              <details>
                <summary className="cursor-pointer font-semibold">More</summary>
                <button type="button" className="mt-1 w-fit rounded-full border border-rose-700 bg-rose-50 px-3 py-1 text-sm font-semibold text-rose-950" onClick={() => setConfirm(confirm === "undo" ? "" : "undo")}>Undo paid</button>
                {confirm === "undo" ? (
                  <div className="mt-1 flex flex-col gap-1">
                    <p>{deskConfirmAsk("Undo paid")}</p>
                    <p className="text-xs text-neutral-500">{actionHint("invoiceUndoPaid")}</p>
                    <button type="button" className="w-fit underline" disabled={Boolean(busy)} onClick={() => run("undo", () => postJobs<{ message: string }>("/jobs/api/invoice", { mode: "invoiceUndoPaid", business: row.business, jobId: row.jobId, title: row.title, address: row.address, number: row.number, confirm: true }).then((result) => result.message))}>{busy === "undo" ? deskBusyLabel : deskConfirmYes}</button>
                    <button type="button" className="w-fit underline" onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                  </div>
                ) : null}
              </details>
            ) : null}
            {actions.prepareEmail ? (
              <div>
                <button type="button" className="font-semibold underline" onClick={() => setConfirm(confirm === "email" ? "" : "email")}>Prepare email</button>
                {confirm === "email" ? (
                  <div className="mt-1 flex flex-col gap-1">
                    <p>{deskConfirmAsk("Prepare email")}</p>
                    <button type="button" className="w-fit underline" onClick={() => { setEmailOpen(true); setConfirm(""); }}>{deskConfirmYes}</button>
                    <button type="button" className="w-fit underline" onClick={() => setConfirm("")}>{deskConfirmNo}</button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {feedback ? <p>{feedback}</p> : null}
          </div>
          {emailOpen ? (
            <InvoiceEmailReview
              business={row.business}
              jobId={row.jobId}
              title={row.title}
              address={row.address}
              testJob={testJob}
              invoiceNumber={row.number}
              pdfUrl={row.pdfUrl}
              greetingName={row.title || row.address}
              invoiceType={row.invoiceType || "general"}
              alreadySent={row.sent}
              onBack={() => setEmailOpen(false)}
              onSent={() => { setEmailOpen(false); onRefresh(); }}
            />
          ) : null}
        </td>
      ) : null}
    </tr>
  );
}
