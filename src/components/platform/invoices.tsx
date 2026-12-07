"use client";

import { useState } from "react";
import Link from "next/link";
import { issueDraft, type InvoiceDraft } from "@/lib/platform/invoices/issue";
import type { ListedJob } from "@/lib/platform/invoices/jobs";
import { editAmountPlan, emptyLedger, type NumberLedger } from "@/lib/platform/invoices/numbering";
import type { CompareView } from "@/lib/platform/invoices/recent";
import { sampleInvoiceReport } from "@/lib/platform/invoices/sample";
import { invoiceSaveTarget, renderInvoicePreview, type InvoiceSaveTarget } from "@/lib/platform/invoices/pdf";
import { printedInvoiceNumber, type InvoiceKind } from "@/lib/platform/invoices/tokens";
import { ReviewCopyButton } from "@/components/platform/feedback";
import type { FeedbackRow } from "@/lib/platform/feedback/store";

const kinds: { id: InvoiceKind; label: string }[] = [
  { id: "general", label: "普通 General" },
  { id: "deposit", label: "订金 Deposit" },
  { id: "stage1", label: "阶段 1 Stage 1" },
  { id: "stage2", label: "阶段 2 Stage 2" },
  { id: "final", label: "尾款 Final" },
];

export function InvoiceShadowScreen({ jobs, compare, databaseNote, reviews = [] }: { jobs: ListedJob[]; compare: CompareView; databaseNote: string; reviews?: FeedbackRow[] }) {
  const report = sampleInvoiceReport();
  const [ledger, setLedger] = useState<NumberLedger>(() => emptyLedger());
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<InvoiceKind>("general");
  const [draft, setDraft] = useState<InvoiceDraft | null>(null);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [paid, setPaid] = useState(false);
  const [bas, setBas] = useState(false);
  const [adjust, setAdjust] = useState("");
  const [save, setSave] = useState<InvoiceSaveTarget | null>(null);
  const [place, setPlace] = useState("");

  function remember(row: { number: string; revision: number; business: string; amount: string; reason: string; kind: string; jobId: string; what: string }) {
    void fetch("/internal/platform/invoices/record", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(row),
    }).then(async (response) => {
      const body = (await response.json().catch(() => null)) as { reason?: string } | null;
      if (body?.reason) setNote((current) => current ? `${current} ${body.reason}` : body.reason ?? "");
    }).catch(() => undefined);
  }

  function issue(job: ListedJob) {
    const amountEx = amount.trim() || job.amountEx;
    if (!amountEx) {
      setNote("填写金额 Enter an amount.");
      return;
    }
    const result = issueDraft(ledger, { job, kind, amountEx, who: "Staff", when: new Date().toISOString() });
    if (!result.ok) {
      setNote(result.reason);
      return;
    }
    setLedger(result.ledger);
    setDraft(result);
    setPlace(job.address);
    setSave(invoiceSaveTarget({ business: job.business, printed: result.printed, address: job.address, issueDate: result.issueDate }));
    setAdjust("");
    setNote(`${result.printed} · GST ${result.gst} · 合计 total ${result.total}`);
    remember({ number: result.number, revision: result.revision, business: job.business, amount: result.amountEx, reason: "Issue", kind: "invoice", jobId: job.id, what: "issue" });
  }

  async function openPdf() {
    if (!draft || !save) return;
    const bytes = await renderInvoicePreview({
      business: draft.business,
      printed: draft.printed,
      customer: draft.tokens.find((token) => token.token === "customer_name" || token.token === "client_name")?.value ?? "",
      address: place,
      description: draft.tokens.find((token) => token.token === "scope_area")?.value ?? "",
      amountEx: draft.amountEx,
      gst: draft.gst,
      total: draft.total,
      due: draft.due,
      folder: save.folder,
      fileName: save.fileName,
    });
    const blob = new Blob([Uint8Array.from(bytes)], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = save.fileName;
    link.click();
    URL.revokeObjectURL(url);
  }

  function changeAmount() {
    const nextAmount = amount.trim() || draft?.amountEx || "";
    if (!draft || !reason.trim() || !nextAmount) {
      setAdjust(reason.trim() && nextAmount ? "填写原因 Enter a reason." : !nextAmount ? "填写金额 Enter an amount." : "填写原因 Enter a reason.");
      return;
    }
    const latest = ledger.versions.filter((item) => item.number === draft.number && item.kind === "invoice").at(-1);
    const marked = paid && latest
      ? { ...ledger, versions: ledger.versions.map((item) => item === latest ? { ...item, paid: true } : item) }
      : ledger;
    const when = new Date().toISOString();
    const edited = editAmountPlan(marked, {
      business: draft.business,
      jobId: draft.jobId,
      number: draft.number,
      newAmount: nextAmount,
      reason: reason.trim(),
      who: "Staff",
      when,
      reminderSent: false,
      basReported: bas,
      issueDate: draft.issueDate,
      testJob: /^TEST\b/i.test(place.trim()) || /^TEST_/i.test(draft.number),
    });
    setLedger(edited.ledger);
    const nextNumber = edited.plan.replacementNumber || draft.number;
    const nextPrinted = edited.plan.replacementNumber ? printedInvoiceNumber(edited.plan.replacementNumber, draft.kind) : draft.printed;
    const nextRevision = edited.plan.replacementNumber ? 1 : edited.plan.version?.revision ?? draft.revision;
    setDraft({ ...draft, number: nextNumber, printed: nextPrinted, revision: nextRevision, amountEx: nextAmount });
    setSave(invoiceSaveTarget({ business: draft.business, printed: nextPrinted, address: place, issueDate: draft.issueDate }));
    const credit = edited.plan.creditNumber ? ` 贷项通知单 Credit note ${edited.plan.creditNumber}. 新发票 New invoice ${edited.plan.replacementNumber}.` : ` 修订 Revision ${nextRevision}.`;
    setAdjust(`${edited.plan.reminder}${credit}`);
    remember({
      number: nextNumber,
      revision: nextRevision,
      business: draft.business,
      amount: nextAmount,
      reason: reason.trim(),
      kind: "invoice",
      jobId: draft.jobId,
      what: edited.plan.creditNumber ? "credit-replace" : "revise",
    });
    if (edited.plan.creditNumber) {
      remember({ number: edited.plan.creditNumber, revision: 1, business: draft.business, amount: draft.amountEx, reason: reason.trim(), kind: "credit", jobId: draft.jobId, what: "credit" });
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm"><Link href="/internal/platform/automations" className="font-semibold text-brand-navy underline">Automations</Link></p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">发票 Tax invoices</h1>
      <p className="mt-2 text-sm text-slate-600">预览 Preview only. Nothing is emailed, and nothing is written to Drive, Make, Notion, or QuickBooks.</p>
      <p className="mt-3 text-sm">{databaseNote}</p>
      <p className="mt-3 text-sm font-semibold text-brand-navy">{compare.headline}</p>
      <label className="mt-4 block text-sm font-semibold" htmlFor="invoice-kind">类型 Type</label>
      <select id="invoice-kind" value={kind} onChange={(event) => setKind(event.target.value as InvoiceKind)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3">
        {kinds.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <label className="mt-3 block text-sm font-semibold" htmlFor="invoice-amount">金额 Amount ex GST</label>
      <input id="invoice-amount" value={amount} onChange={(event) => setAmount(event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
      {jobs.length === 0 ? <p className="mt-4 text-sm">没有待开票的工单 No jobs are ready to invoice.</p> : null}
      <ul className="mt-4 space-y-3">
        {jobs.map((job) => (
          <li key={job.id} className="rounded-md border border-slate-200 p-3 text-sm">
            <p className="font-semibold text-brand-navy">{job.title}</p>
            <p className="text-slate-600">{job.business === "emoro" ? "Emoro" : "Emporo"} · {job.status}{job.customer ? ` · ${job.customer}` : ""}{job.amountEx ? ` · ${job.amountEx} ex GST` : ""}</p>
            <button type="button" onClick={() => issue(job)} className="mt-2 h-10 rounded-md bg-brand-navy px-3 text-sm font-semibold text-white">开票 Issue</button>
          </li>
        ))}
      </ul>
      <section className="mt-6">
        <h2 className="text-sm font-semibold text-brand-navy">好评</h2>
        {reviews.length === 0 ? <p className="mt-2 text-sm">没有可引用的好评。</p> : null}
        <ul className="mt-2 space-y-3">
          {reviews.map((review) => (
            <li key={review.id} className="rounded-md border border-slate-200 p-3 text-sm">
              <p className="font-semibold">{review.address || review.jobId}</p>
              <p className="mt-1 text-slate-700">{review.comment ? `"${review.comment}"` : "No comment."} · {review.score == null ? `${review.stars} stars` : `${review.score}/10`} · {review.quoteState === "quoted" ? "已引用" : "未引用"}</p>
              <ReviewCopyButton row={review} />
            </li>
          ))}
        </ul>
      </section>
      {note ? <p className="mt-4 text-sm">{note}</p> : null}
      {draft ? (
        <div className="mt-4 rounded-md border border-slate-200 p-3 text-sm">
          <p className="font-semibold">预览 Preview · {draft.printed}</p>
          <p>不含税 Ex GST {draft.amountEx} · GST {draft.gst} · 合计 Total {draft.total}</p>
          <p>到期 Due {draft.due}. 逾期提醒 Overdue reminder {draft.reminderDue}, using the current amount.</p>
          {save ? (
            <div className="mt-3">
              <p className="font-semibold">PDF 预览 Shadow PDF</p>
              <p>会放在 Would be saved in {save.folder}</p>
              <p>{save.fileName}</p>
              <p>没有写入 Drive。The live folder is left as it is.</p>
              <button type="button" onClick={() => void openPdf()} className="mt-2 h-10 rounded-md border border-brand-navy px-3 font-semibold text-brand-navy">打开 PDF Open PDF</button>
            </div>
          ) : null}
          <label className="mt-3 block font-semibold" htmlFor="adjust-reason">原因 Reason</label>
          <input id="adjust-reason" value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3" />
          <label className="mt-2 flex items-center gap-2"><input type="checkbox" checked={paid} onChange={(event) => setPaid(event.target.checked)} />已付款 Paid</label>
          <label className="mt-1 flex items-center gap-2"><input type="checkbox" checked={bas} onChange={(event) => setBas(event.target.checked)} />已报 BAS BAS reported</label>
          <button type="button" onClick={changeAmount} className="mt-2 h-10 rounded-md border border-brand-navy px-3 font-semibold text-brand-navy">改金额 Adjust amount</button>
          {adjust ? <p className="mt-2">{adjust}</p> : null}
          <ul className="mt-3 space-y-1 text-slate-700">
            {ledger.audit.map((entry) => <li key={`${entry.when}-${entry.what}-${entry.number}`}>{entry.who} · {entry.what} · {entry.number} · {entry.why}</li>)}
          </ul>
        </div>
      ) : null}
      <details className="mt-8">
        <summary className="cursor-pointer text-sm font-semibold text-brand-navy">Details (后台详情)</summary>
        {compare.lines.length > 0 ? <ul className="mt-3 list-disc pl-5 text-sm text-slate-700">{compare.lines.map((line) => <li key={line}>{line}</li>)}</ul> : null}
        <p className="mt-2 text-sm text-slate-700">Separate counters start at EMB_INV_{String(report.seeds.emoro).padStart(4, "0")} and EMP_INV_{String(report.seeds.emporo).padStart(4, "0")}. {report.creditPending} One job keeps one base number. The reminder sender is not called.</p>
        <p className="mt-2 text-sm text-slate-700">Sample compare: {report.matches} matches, {report.mismatches} mismatches, {report.missing} missing, {report.exceptionCount} data exceptions. This sample is not the live count.</p>
        <h2 className="mt-4 text-sm font-semibold">Make bugs, not copied</h2>
        <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">{report.bugs.map((line) => <li key={line}>{line}</li>)}</ul>
        <h2 className="mt-4 text-sm font-semibold">Quirks kept</h2>
        <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">{report.quirks.map((line) => <li key={line}>{line}</li>)}</ul>
        <h2 className="mt-4 text-sm font-semibold">Data exceptions</h2>
        <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">{report.exceptions.map((line) => <li key={line}>{line}</li>)}</ul>
      </details>
    </div>
  );
}
