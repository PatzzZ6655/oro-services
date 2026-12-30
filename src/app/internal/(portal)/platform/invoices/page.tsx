import { redirect } from "next/navigation";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { Suspense } from "react";
import type { Metadata } from "next";
import { InvoiceShadowScreen } from "@/components/platform/invoices";
import { requireUser } from "@/lib/auth/current";
import { melbourneToday } from "@/lib/appointments";
import { loadCachedBoard } from "@/lib/platform-jobs/live";
import { invoiceJobsFromBoard } from "@/lib/platform/invoices/jobs";
import { loadCachedInvoiceCompare } from "@/lib/platform/invoices/recent-live";
import { rowKind } from "@/lib/platform/feedback/copy";
import { loadFeedback } from "@/lib/platform/feedback/live";
import { platformConnectionNote } from "@/lib/platform/jobs/store";

export const metadata: Metadata = { title: "Tax invoices" };
export const maxDuration = 60;

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-16 text-sm text-slate-600">Loading jobs…</p>}>
      <Screen />
    </Suspense>
  );
}

async function Screen() {
  await requireUser();
  if (neonOnlyOn()) redirect("/jobs/invoices");
  const [load, compare, databaseNote, feedback] = await Promise.all([loadCachedBoard(melbourneToday()), loadCachedInvoiceCompare(), platformConnectionNote(), loadFeedback()]);
  const reviews = feedback.rows.filter((row) => rowKind(row) === "good");
  return <InvoiceShadowScreen jobs={invoiceJobsFromBoard(load)} compare={compare} databaseNote={databaseNote} reviews={reviews} />;
}
