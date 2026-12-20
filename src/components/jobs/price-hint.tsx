"use client";

import { useEffect, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import type { PriceHistoryHint } from "@/lib/jobs-app/price-history";
import type { Business } from "@/lib/jobs-app/types";

function money(value: number): string {
  return new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(value);
}

function shortDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const [year, month, day] = value.split("-");
  return `${day}/${month}/${year}`;
}

export function PriceHintLine({ business, text }: { business: Business; text: string }) {
  const [hint, setHint] = useState<PriceHistoryHint | null>(null);
  const next = text.trim();

  useEffect(() => {
    if (next.length < 3) return;
    let cancel = false;
    const timer = window.setTimeout(() => {
      postJobs<{ hint: PriceHistoryHint | null }>("/jobs/api/library", { mode: "price", business, text: next })
        .then((result) => { if (!cancel) setHint(result.hint); })
        .catch(() => { if (!cancel) setHint(null); });
    }, 250);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [business, next]);

  if (next.length < 3 || !hint) return null;
  const href = hint.latest?.docUrl || hint.latest?.pdfUrl || "";
  if (hint.source === "snapshot") {
    return (
      <p className="text-sm text-neutral-700">
        {hint.text}
        <span className="mt-1 block text-xs text-slate-500">仅供参考，不会改动你填写的金额。</span>
      </p>
    );
  }
  return (
    <p className="text-sm text-neutral-700">
      {hint.count} past {hint.count === 1 ? "job" : "jobs"} · {money(hint.minIncGst)}–{money(hint.maxIncGst)} inc GST
      {hint.latest?.amountIncGst != null ? ` · latest ${money(hint.latest.amountIncGst)}` : ""}
      {hint.latest?.docDate ? ` on ${shortDate(hint.latest.docDate)}` : ""}
      {hint.latest?.docNumber ? ` · ${hint.latest.docNumber}` : ""}
      {href ? <> · <a href={href} target="_blank" rel="noreferrer" className="font-semibold underline">Open document</a></> : null}
      <span className="mt-1 block text-xs text-slate-500">仅供参考，不会改动你填写的金额。</span>
    </p>
  );
}
