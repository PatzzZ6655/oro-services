import { Suspense } from "react";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth/current";
import { platformConnectionNote, latestParallelSummary } from "@/lib/platform/jobs/store";

export const metadata: Metadata = { title: "Parallel run" };
export const maxDuration = 60;

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-16 text-sm text-slate-600">Loading the parallel report…</p>}>
      <Screen />
    </Suspense>
  );
}

async function Screen() {
  await requireUser();
  const [note, report] = await Promise.all([platformConnectionNote(), latestParallelSummary()]);
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <h1 className="text-2xl font-semibold text-brand-navy">对照 Parallel run</h1>
      <p className="mt-3 text-sm">{note}</p>
      <p className="mt-4 text-sm font-semibold">{report?.summary || "还没有每日对照。No daily compare yet."}</p>
      <details className="mt-6">
        <summary className="cursor-pointer text-sm font-semibold text-brand-navy">Details (后台详情)</summary>
        <pre className="mt-3 whitespace-pre-wrap font-sans text-sm text-slate-700">{report?.detail || "One daily import runs at 6:00 pm Melbourne. A 15-minute schedule needs the Vercel Pro plan. Nothing is emailed."}</pre>
      </details>
    </div>
  );
}
