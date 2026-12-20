"use client";

import { useEffect, useMemo, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { fieldClass } from "@/components/jobs/ui";
import type { PriceHistoryEntry, PriceHistorySearchResult, PriceHistorySourceKind } from "@/lib/jobs-app/price-history";

function money(value: number | null | undefined): string {
  if (value == null) return "—";
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(value);
}

function shortDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value || "—";
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

function sourceLabel(value: string): string {
  if (value === "email_quote") return "Email quote";
  if (value === "other_company") return "Other company";
  if (value === "invoice") return "Invoice";
  if (value === "quote") return "Quote";
  return value;
}

function businessLabel(value: string): string {
  if (value === "emoro") return "Emoro";
  if (value === "emporo") return "Emporo";
  if (value === "other") return "Other";
  return value;
}

function docHref(row: PriceHistoryEntry): string {
  return row.docUrl || row.pdfUrl;
}

export function PriceHistoryPanel() {
  const [query, setQuery] = useState("");
  const [trade, setTrade] = useState("");
  const [workType, setWorkType] = useState("");
  const [business, setBusiness] = useState<"all" | "emoro" | "emporo" | "other">("all");
  const [sourceKind, setSourceKind] = useState<"all" | PriceHistorySourceKind>("all");
  const [result, setResult] = useState<PriceHistorySearchResult | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancel = false;
    const timer = window.setTimeout(() => {
      postJobs<PriceHistorySearchResult & { ok: true }>("/jobs/api/library", {
        mode: "price-history",
        q: query,
        trade,
        workType,
        business,
        sourceKind,
      }).then((next) => {
        if (!cancel) {
          setResult(next);
          setError("");
        }
      }).catch(() => {
        if (!cancel) {
          setResult({ rows: [], stats: { count: 0, minIncGst: null, maxIncGst: null, medianIncGst: null, latestDate: "", latestIncGst: null }, trades: [], workTypes: [], source: "snapshot" });
          setError("The price history could not be loaded.");
        }
      });
    }, 200);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [query, trade, workType, business, sourceKind]);

  const workTypes = useMemo(() => result?.workTypes ?? [], [result]);

  return (
    <section className="flex flex-col gap-3 px-4 py-4 min-[1100px]:px-6">
      <div className="flex flex-col gap-2 min-[1100px]:flex-row min-[1100px]:flex-wrap">
        <input value={query} onChange={(event) => setQuery(event.target.value)} className={`${fieldClass} min-[1100px]:max-w-sm`} placeholder="Search number, address, trade, or work" aria-label="Search price history" />
        <select value={trade} onChange={(event) => { setTrade(event.target.value); setWorkType(""); }} className={`${fieldClass} min-[1100px]:max-w-xs`} aria-label="Trade">
          <option value="">All trades</option>
          {(result?.trades ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select value={workType} onChange={(event) => setWorkType(event.target.value)} className={`${fieldClass} min-[1100px]:max-w-sm`} aria-label="Work type">
          <option value="">All work types</option>
          {workTypes.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select value={business} onChange={(event) => setBusiness(event.target.value as typeof business)} className={`${fieldClass} min-[1100px]:max-w-xs`} aria-label="Business">
          <option value="all">All businesses</option>
          <option value="emoro">Emoro</option>
          <option value="emporo">Emporo</option>
          <option value="other">Other</option>
        </select>
        <select value={sourceKind} onChange={(event) => setSourceKind(event.target.value as typeof sourceKind)} className={`${fieldClass} min-[1100px]:max-w-xs`} aria-label="Source">
          <option value="all">All sources</option>
          <option value="invoice">Invoice</option>
          <option value="quote">Quote</option>
          <option value="email_quote">Email quote</option>
          <option value="other_company">Other company</option>
        </select>
      </div>
      <p className="text-xs text-slate-500">仅供参考，不会改动报价或发票金额。</p>
      {error ? <p className="text-base">{error}</p> : null}
      {result === null ? <p className="text-base">Loading</p> : (
        <p className="text-sm text-slate-700">
          {result.stats.count} in stats
          {result.stats.minIncGst != null && result.stats.maxIncGst != null ? ` · ${money(result.stats.minIncGst)}–${money(result.stats.maxIncGst)} inc GST` : ""}
          {result.stats.medianIncGst != null ? ` · median ${money(result.stats.medianIncGst)}` : ""}
          {result.stats.latestDate ? ` · latest ${shortDate(result.stats.latestDate)}` : ""}
          {result.stats.latestIncGst != null ? ` ${money(result.stats.latestIncGst)}` : ""}
        </p>
      )}
      {result && result.rows.length === 0 ? <p className="text-base">No price history rows match this search.</p> : null}
      {result && result.rows.length > 0 ? (
        <>
          <ul className="flex flex-col gap-3 min-[1100px]:hidden">
            {result.rows.map((row) => {
              const href = docHref(row);
              return (
                <li key={row.entryKey} className="rounded-2xl border border-slate-200 px-4 py-3">
                  <p className="text-sm font-semibold">{row.docNumber || row.workType || "—"}</p>
                  <p className="mt-1 text-sm">{shortDate(row.docDate)} · {businessLabel(row.business)} · {sourceLabel(row.sourceKind)}</p>
                  <p className="mt-1 text-sm">{[row.trade, row.workType].filter(Boolean).join(" · ") || "—"}</p>
                  <p className="mt-1 break-words text-sm">{row.address || "—"}</p>
                  <p className="mt-1 text-sm">{row.summary || "—"}</p>
                  <p className="mt-1 text-sm font-semibold tabular-nums">{money(row.amountIncGst)} inc GST</p>
                  {row.needsCheck ? <p className="mt-1 text-xs font-semibold text-amber-800">Needs check</p> : null}
                  {href ? <a href={href} target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm font-semibold underline">Open document</a> : null}
                </li>
              );
            })}
          </ul>
          <div className="hidden min-[1100px]:block">
            <table className="w-full table-fixed border-separate border-spacing-0 text-left text-sm">
              <colgroup>
                <col className="w-[6rem]" />
                <col className="w-[8.5rem]" />
                <col className="w-[6.5rem]" />
                <col className="w-[14%]" />
                <col className="w-[12%]" />
                <col />
                <col className="w-[7.75rem]" />
                <col className="w-[3.75rem]" />
              </colgroup>
              <thead>
                <tr className="align-bottom text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="border-b border-slate-200 px-2 py-2">Date</th>
                  <th className="border-b border-slate-200 px-2 py-2">Number</th>
                  <th className="border-b border-slate-200 px-2 py-2">Business / source</th>
                  <th className="border-b border-slate-200 px-2 py-2">Trade / work type</th>
                  <th className="border-b border-slate-200 px-2 py-2">Address</th>
                  <th className="border-b border-slate-200 px-2 py-2">Summary</th>
                  <th className="border-b border-slate-200 px-2 py-2 text-right whitespace-nowrap">Amount inc GST</th>
                  <th className="border-b border-slate-200 px-2 py-2">Link</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row) => {
                  const href = docHref(row);
                  return (
                    <tr key={row.entryKey} className="align-top">
                      <td className="border-b border-slate-200 px-2 py-2 whitespace-nowrap">{shortDate(row.docDate)}</td>
                      <td className="border-b border-slate-200 px-2 py-2 font-semibold break-words">{row.docNumber || "—"}</td>
                      <td className="border-b border-slate-200 px-2 py-2 break-words">{businessLabel(row.business)}<span className="block text-slate-600">{sourceLabel(row.sourceKind)}</span></td>
                      <td className="border-b border-slate-200 px-2 py-2 break-words">{[row.trade, row.workType].filter(Boolean).join(" · ") || "—"}</td>
                      <td className="border-b border-slate-200 px-2 py-2 break-words">{row.address || "—"}</td>
                      <td className="border-b border-slate-200 px-2 py-2 break-words">{row.summary || "—"}{row.needsCheck ? <span className="mt-1 block text-xs font-semibold text-amber-800">Needs check</span> : null}</td>
                      <td className="border-b border-slate-200 px-2 py-2 text-right tabular-nums whitespace-nowrap">{money(row.amountIncGst)}</td>
                      <td className="border-b border-slate-200 px-2 py-2">{href ? <a href={href} target="_blank" rel="noreferrer" className="font-semibold underline">Open</a> : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}
