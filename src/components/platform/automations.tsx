"use client";

import { useState } from "react";
import { automations, laterFlows } from "@/lib/platform/automations/catalog";
import { sampleReport, testEmail, testPhone } from "@/lib/platform/automations/sample";

export function AutomationsScreen({ neonOnly = false }: { neonOnly?: boolean }) {
  const [report, setReport] = useState(() => sampleReport());
  const matches = report.compare.filter((row) => row.match).length;
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <h1 className="text-2xl font-semibold text-brand-navy">Shadow automations</h1>
      <p className="mt-2 text-sm"><a href={neonOnly ? "/jobs/invoices" : "/internal/platform/invoices"} className="font-semibold text-brand-navy underline">{neonOnly ? "Tax invoices" : "Tax invoice shadow"}</a></p>
      <p className="mt-2 text-sm"><a href="/internal/platform/billing" className="font-semibold text-brand-navy underline">Billing shadow</a></p>
      <p className="mt-2 text-sm"><a href={neonOnly ? "/jobs/calendar" : "/internal/platform/schedule"} className="font-semibold text-brand-navy underline">{neonOnly ? "Calendar" : "Schedule emails"}</a></p>
      <p className="mt-2 text-sm"><a href="/internal/platform/parallel" className="font-semibold text-brand-navy underline">Parallel run</a></p>
      <p className="mt-2 text-sm text-slate-600">Dry run only. Nothing is emailed, texted, posted, or written to Notion, Make, or Google. Live sending is off.</p>
      <p className="mt-2 text-sm text-slate-600">Sample uses {testEmail} and {testPhone}. Make scenario numbers are shown. Hook addresses are not.</p>
      <button type="button" className="mt-4 h-10 rounded-md bg-brand-navy px-3 text-sm font-semibold text-white" onClick={() => setReport(sampleReport())}>Run shadow sample</button>
      <p className="mt-4 text-sm font-semibold">{matches} matches, {report.compare.length - matches} mismatches</p>
      <ul className="mt-4 space-y-3">
        {automations.map((card) => (
          <li key={card.id} className="rounded-md border border-slate-200 bg-white p-3">
            <h2 className="text-base font-semibold text-brand-navy">{card.name}</h2>
            <p className="mt-1 text-xs text-slate-500">Make {card.makeScenarioId} · {card.schedule} · hook {card.hookPrefix}</p>
            <p className="mt-2 text-sm">{card.why}</p>
            <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">
              {card.mapping.map((line) => <li key={line}>{line}</li>)}
            </ul>
          </li>
        ))}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Latest shadow log</h2>
      <ul className="mt-2 space-y-2">
        {report.results.map((row) => (
          <li key={`${row.flow}-${row.id}`} className="rounded-md border border-slate-200 p-2 text-sm">
            <p className="font-semibold">{row.flow} · {row.id}</p>
            {row.actions.length === 0 ? <p>No action.</p> : row.actions.map((action) => (
              <p key={`${action.type}-${action.summary}`}>{action.type}: {action.summary}. {action.reason}</p>
            ))}
          </li>
        ))}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Compare</h2>
      <ul className="mt-2 space-y-2">
        {report.compare.map((row) => (
          <li key={`${row.flow}-${row.id}`} className="rounded-md border border-slate-200 p-2 text-sm">
            <p className="font-semibold">{row.match ? "Match" : "Mismatch"} · {row.flow} · {row.id}</p>
            <p>{row.reason}</p>
          </li>
        ))}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Next flows</h2>
      <ol className="mt-2 list-decimal pl-5 text-sm text-slate-700">
        {laterFlows.map((line) => <li key={line}>{line}</li>)}
      </ol>
    </div>
  );
}
