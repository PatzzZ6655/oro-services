import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/current";
import { listVouchers } from "@/lib/platform/vouchers/run";

export const metadata: Metadata = { title: "Vouchers" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-16 text-sm text-slate-600">Loading vouchers…</p>}>
      <Screen />
    </Suspense>
  );
}

function when(value: Date | string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toISOString().slice(0, 10);
}

async function Screen() {
  await requireUser();
  const listed = await listVouchers();
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm">
        <Link href="/internal" className="font-semibold text-brand-navy underline">Staff portal</Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">Vouchers</h1>
      <p className="mt-2 text-sm text-slate-600">Issued from Leave. Void is the only change from this list. Nothing is sent.</p>
      <p className="mt-3 text-sm">{listed.note}</p>
      {listed.rows.length === 0 ? <p className="mt-4 text-sm">No vouchers.</p> : null}
      <ul className="mt-4 space-y-3">
        {listed.rows.map((row) => (
          <li key={row.code} className="rounded-md border border-slate-200 p-3 text-sm">
            <p className="font-semibold text-brand-navy">{row.code} · {row.status}</p>
            <p className="text-slate-600">{row.phone || "No phone"} · {row.business} · ${Number(row.amount) || 60}</p>
            <p className="text-slate-600">Job {row.job_id} · expires {when(row.expires_at)}</p>
            {row.status === "issued" ? (
              <form action="/internal/platform/vouchers/void" method="post" className="mt-2">
                <input type="hidden" name="code" value={row.code} />
                <button type="submit" className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800">
                  Void
                </button>
              </form>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
