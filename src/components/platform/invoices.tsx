"use client";

import Link from "next/link";
import { sampleInvoiceReport } from "@/lib/platform/invoices/sample";

export function InvoiceShadowScreen() {
  const report = sampleInvoiceReport();
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm"><Link href="/internal/platform/automations" className="font-semibold text-brand-navy underline">Automations</Link></p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">Tax invoice shadow</h1>
      <p className="mt-2 text-sm text-slate-600">Dry run only. No document is copied, no email is sent, and QuickBooks is not called. Make is not changed. The sample below is not the live Neon count.</p>
      <h2 className="mt-6 text-base font-semibold">Token sample</h2>
      <ul className="mt-2 space-y-1 text-sm">
        {report.tokens.map((token) => <li key={token.token}>{token.token} from {token.notionField}</li>)}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Sample compare</h2>
      <p className="mt-2 text-sm">{report.matches} matches, {report.mismatches} mismatches, {report.missing} missing, {report.exceptionCount} data exceptions. The compare reads the doc name and text. An empty amount is missing. The doubled final suffix is a mismatch because the platform prints the suffix once.</p>
      <ul className="mt-2 space-y-2">
        {report.compare.map((row) => (
          <li key={row.id} className="rounded-md border border-slate-200 p-2 text-sm">
            <p className="font-semibold">{row.status} · {row.id}</p>
            {row.mismatches.length > 0 ? <p>{row.mismatches.join(", ")}</p> : null}
            {row.exception ? <p>{row.exception}</p> : null}
          </li>
        ))}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Make bugs, not copied</h2>
      <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">
        {report.bugs.map((line) => <li key={line}>{line}</li>)}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Quirks kept from Make</h2>
      <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">
        {report.quirks.map((line) => <li key={line}>{line}</li>)}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Data exceptions</h2>
      <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">
        {report.exceptions.map((line) => <li key={line}>{line}</li>)}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Numbering</h2>
      <p className="mt-2 text-sm">Separate counters. Emoro's next number is EMB_INV_{String(report.seeds.emoro).padStart(4, "0")}. Emporo's next number is EMP_INV_{String(report.seeds.emporo).padStart(4, "0")}. One job keeps one base. Deposit, stage, and final add _D, _S1, _S2, or _F to that base. Issued {report.number}. Unpaid edits kept {report.revision} revisions of that number. After it was paid, the credit is {report.credit} and the replacement is {report.replacement}. {report.creditPending}</p>
      <h2 className="mt-6 text-base font-semibold">Edit amount</h2>
      <p className="mt-2 text-sm">{report.edit.pdf}</p>
      <p className="mt-1 text-sm">{report.edit.quickbooks}</p>
      <p className="mt-1 text-sm">{report.edit.reminder}</p>
      <h2 className="mt-6 text-base font-semibold">Schedule Created, design only</h2>
      <p className="mt-2 text-sm">A tenant who already received an Already booked intro is skipped. The property manager is skipped only when CC PM was ticked. In the sample, the kept recipient is {report.kept.join(", ") || "none"}. Schedule Updated still sends. This rule is not wired into the calendar action.</p>
    </div>
  );
}
