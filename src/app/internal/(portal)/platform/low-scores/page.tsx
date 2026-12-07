import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/current";
import { openPmReviewQuery, listLowScores } from "@/lib/platform/pm-review/run";

export const metadata: Metadata = { title: "Low scores" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-16 text-sm text-slate-600">Loading low scores…</p>}>
      <Screen />
    </Suspense>
  );
}

async function Screen() {
  await requireUser();
  const opened = await openPmReviewQuery();
  const rows = "refused" in opened ? [] : await listLowScores(opened.query);
  const note = "refused" in opened ? opened.refused : "The test database is connected.";
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm">
        <Link href="/internal" className="font-semibold text-brand-navy underline">Staff portal</Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">Low scores</h1>
      <p className="mt-2 text-sm text-slate-600">Scores of 0–5. Nothing is emailed from this list.</p>
      <p className="mt-3 text-sm">{note}</p>
      {rows.length === 0 ? <p className="mt-4 text-sm">No low scores.</p> : null}
      <ul className="mt-4 space-y-3">
        {rows.map((row) => (
          <li key={row.job_id} className="rounded-md border border-slate-200 p-3 text-sm">
            <p className="font-semibold text-brand-navy">{row.score}/10 · {row.handled_at ? "Handled" : "Unhandled"}</p>
            <p className="text-slate-600">{row.phone || "No phone"} · {row.business}</p>
            <p className="mt-2 whitespace-pre-wrap">{row.comment || "No comment."}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
