"use client";

import { useState } from "react";
import Link from "next/link";
import { filterBillingDocs, melbourneStamp } from "@/lib/platform/billing/list";
import type { BillingDocRow } from "@/lib/platform/billing/types";

function company(value: BillingDocRow["business"]): string {
  return value === "emporo" ? "Emporo" : "Emoro";
}

export function BillingShadowScreen({ docs, flagOn, note, win }: { docs: BillingDocRow[]; flagOn: boolean; note: string; win: { quotes: number; accepted: number; rate: string } }) {
  const [query, setQuery] = useState("");
  const shown = filterBillingDocs(docs, query);
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm">
        <Link href="/internal" className="font-semibold text-brand-navy underline">
          Staff portal
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">Billing shadow</h1>
      <p className="mt-2 text-sm text-slate-600">Shadow copies of TEST quotes and tax invoices. Nothing here is sent.</p>
      <p className="mt-3 text-sm">Quotes {win.quotes} · Accepted {win.accepted} · Win rate {win.rate}</p>
      <label className="mt-4 flex flex-col gap-1 text-sm">
        Search by job, address, or quote number
        <input value={query} onChange={(event) => setQuery(event.target.value)} className="rounded-md border border-slate-300 px-3 py-2" />
      </label>
      {note ? <p className="mt-3 text-sm">{note}</p> : null}
      {shown.length === 0 ? <p className="mt-6 text-sm">No shadow quotes or invoices yet.</p> : (
        <table className="mt-6 w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-slate-600">
              <th className="py-2 pr-3 font-semibold">Kind</th>
              <th className="py-2 pr-3 font-semibold">Company</th>
              <th className="py-2 pr-3 font-semibold">TEST job</th>
              <th className="py-2 pr-3 font-semibold">Shadow number</th>
              <th className="py-2 pr-3 font-semibold">Revision</th>
              <th className="py-2 pr-3 font-semibold">Created</th>
              <th className="py-2 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((doc) => (
              <tr key={doc.id} className="border-b border-slate-100">
                <td className="py-2 pr-3">{doc.kind}</td>
                <td className="py-2 pr-3">{company(doc.business)}</td>
                <td className="py-2 pr-3">{doc.isTest ? "TEST" : ""}</td>
                <td className="py-2 pr-3">{doc.number.trim() ? doc.number : "number assigned on send"}</td>
                <td className="py-2 pr-3">{doc.revision}</td>
                <td className="py-2 pr-3">{melbourneStamp(doc.createdAt)}</td>
                <td className="py-2">{doc.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <details className="mt-6 text-sm">
        <summary className="cursor-pointer font-semibold text-brand-navy">Details</summary>
        <p className="mt-3">Shadow recording is {flagOn ? "on" : "off"}.</p>
        {docs.map((doc) => (
          <pre key={doc.id} className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-md bg-slate-50 p-3 text-xs">
            {doc.number}{`\n`}{JSON.stringify(doc.sections, null, 2)}
          </pre>
        ))}
      </details>
    </div>
  );
}
