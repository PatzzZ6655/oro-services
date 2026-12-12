"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { ActionHint } from "@/components/jobs/action-hint";
import { quoteFileLink, quoteUpdateShouldSend, quoteUpdateTap } from "@/lib/platform/billing/quote-link";
import type { DeskDoc, DeskRow } from "@/lib/jobs-app/desk-list";
import type { Business } from "@/lib/jobs-app/types";

function docHref(docId: string): string {
  return docId ? `https://docs.google.com/document/d/${docId}` : "";
}

export function DeskList() {
  const [business, setBusiness] = useState<Business>("emoro");
  const [rows, setRows] = useState<DeskRow[] | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const lock = useRef({ held: false });

  useEffect(() => {
    let cancel = false;
    setRows(null);
    setError("");
    postJobs<{ rows: DeskRow[] }>("/jobs/api/desk", { business })
      .then((result) => { if (!cancel) setRows(result.rows); })
      .catch(() => { if (!cancel) { setRows([]); setError("The list could not be loaded."); } });
    return () => { cancel = true; };
  }, [business]);

  function remember(jobId: string, kind: "quote" | "invoice", pageId: string, pdfUrl: string) {
    setRows((current) => (current ?? []).map((row) => {
      if (row.jobId !== jobId) return row;
      if (kind === "quote" && row.quote?.pageId === pageId) return { ...row, quote: { ...row.quote, pdfUrl } };
      return { ...row, invoices: row.invoices.map((invoice) => invoice.pageId === pageId ? { ...invoice, pdfUrl } : invoice) };
    }));
  }

  function updateQuote(row: DeskRow, quote: DeskDoc) {
    if (!quoteUpdateShouldSend(quote.docId, lock.current)) return;
    setError("");
    void postJobs<{ message: string; pdfId?: string; pdfUrl?: string }>("/jobs/api/quote", {
      mode: "quoteRefresh",
      business: row.business,
      jobId: row.jobId,
      title: row.title,
      address: row.address,
      docId: quote.docId,
      pageId: quote.pageId,
      number: quote.number,
    }).then((result) => {
      setNote(result.message);
      const href = quoteFileLink(result.pdfId ?? "", result.pdfUrl ?? "");
      if (href) remember(row.jobId, "quote", quote.pageId, href);
    }).catch((reason: unknown) => {
      setError(reason instanceof JobsClientError ? reason.message : "The quote was not updated. The PDF was not changed.");
    }).finally(() => { lock.current.held = false; });
  }

  function updateInvoice(row: DeskRow, invoice: DeskDoc) {
    if (!quoteUpdateShouldSend(invoice.docId, lock.current)) return;
    setError("");
    void postJobs<{ message: string; pdfId?: string; pdfUrl?: string }>("/jobs/api/invoice", {
      mode: "invoiceRefresh",
      business: row.business,
      jobId: row.jobId,
      title: row.title,
      address: row.address,
      docId: invoice.docId,
      number: invoice.number,
    }).then((result) => {
      setNote(result.message);
      const href = quoteFileLink(result.pdfId ?? "", result.pdfUrl ?? "");
      if (href) remember(row.jobId, "invoice", invoice.pageId, href);
    }).catch((reason: unknown) => {
      setError(reason instanceof JobsClientError ? reason.message : "The invoice was not updated. The PDF was not changed.");
    }).finally(() => { lock.current.held = false; });
  }

  return (
    <div className="min-h-dvh bg-white text-black">
      <p className="px-6 py-16 text-base min-[1100px]:hidden">Open this list on a desktop screen.</p>
      <div className="hidden min-h-dvh min-[1100px]:flex min-[1100px]:flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-black px-6 py-4">
          <div>
            <Link href="/jobs" className="text-sm font-semibold underline">Jobs</Link>
            <h1 className="text-2xl font-semibold">Quotes and invoices</h1>
          </div>
          <div className="flex gap-2" role="group" aria-label="Business">
            {(["emoro", "emporo"] as const).map((company) => (
              <button key={company} type="button" aria-pressed={business === company} onClick={() => setBusiness(company)} className={`min-h-11 rounded-full border border-black px-4 text-sm font-semibold ${business === company ? "bg-black text-white" : "bg-white"}`}>
                {company === "emoro" ? "Emoro" : "Emporo"}
              </button>
            ))}
          </div>
        </header>
        {error ? <p className="px-6 py-3 text-base">{error}</p> : null}
        {note ? <p className="px-6 py-3 text-base">{note}</p> : null}
        {rows === null ? <p className="px-6 py-6 text-base">Loading</p> : null}
        {rows && rows.length === 0 ? <p className="px-6 py-6 text-base">No jobs for this business.</p> : null}
        {rows && rows.length > 0 ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full border-separate border-spacing-0 text-left text-sm">
              <thead>
                <tr className="text-xs font-semibold uppercase">
                  <th className="sticky top-0 border-b border-black bg-white px-4 py-2">Address</th>
                  <th className="sticky top-0 border-b border-black bg-white px-4 py-2">Status</th>
                  <th className="sticky top-0 border-b border-black bg-white px-4 py-2">Quote</th>
                  <th className="sticky top-0 border-b border-black bg-white px-4 py-2">Tax invoice</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.jobId} className="align-top">
                    <td className="border-b border-black px-4 py-3">{row.address || row.title}</td>
                    <td className="border-b border-black px-4 py-3">{row.status}</td>
                    <td className="border-b border-black px-4 py-3">
                      {row.quote ? <DocActions label={row.quote.number || "Quote"} doc={row.quote} hint="quoteUpdate" onUpdate={() => updateQuote(row, row.quote as DeskDoc)} /> : null}
                    </td>
                    <td className="border-b border-black px-4 py-3">
                      <div className="flex flex-col gap-3">
                        {row.invoices.map((invoice) => (
                          <DocActions key={invoice.pageId} label={invoice.number || "Invoice"} doc={invoice} hint="invoiceUpdate" onUpdate={() => updateInvoice(row, invoice)} />
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DocActions({ label, doc, hint, onUpdate }: { label: string; doc: DeskDoc; hint: "quoteUpdate" | "invoiceUpdate"; onUpdate: () => void }) {
  const href = docHref(doc.docId);
  return (
    <div className="flex flex-col gap-1">
      <p className="font-semibold">{label}</p>
      {href ? <a href={href} className="w-fit font-semibold underline" target="_blank" rel="noopener noreferrer">Edit</a> : null}
      {doc.pdfUrl ? <a href={doc.pdfUrl} className="w-fit font-semibold underline" target="_blank" rel="noopener noreferrer">PDF</a> : null}
      {doc.docId ? (
        <>
          <button type="button" className="w-fit underline" onPointerDown={(event) => { event.currentTarget.dataset.tapY = String(event.clientY); }} onPointerUp={(event) => { if (quoteUpdateTap(Number(event.currentTarget.dataset.tapY ?? event.clientY), event.clientY)) onUpdate(); }} onClick={onUpdate}>Update</button>
          <ActionHint id={hint} />
        </>
      ) : null}
    </div>
  );
}
