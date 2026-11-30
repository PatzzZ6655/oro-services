import { Suspense } from "react";
import type { Metadata } from "next";
import { InvoiceShadowScreen } from "@/components/platform/invoices";
import { requireUser } from "@/lib/auth/current";
import { melbourneToday } from "@/lib/appointments";
import { loadCachedBoard } from "@/lib/platform-jobs/live";
import { invoiceJobsFromBoard } from "@/lib/platform/invoices/jobs";
import { loadCachedInvoiceCompare } from "@/lib/platform/invoices/recent-live";

export const metadata: Metadata = { title: "Tax invoices" };
export const maxDuration = 60;

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-16 text-sm text-slate-600">Loading jobs from Notion…</p>}>
      <Screen />
    </Suspense>
  );
}

async function Screen() {
  await requireUser();
  const [load, compare] = await Promise.all([loadCachedBoard(melbourneToday()), loadCachedInvoiceCompare()]);
  return <InvoiceShadowScreen jobs={invoiceJobsFromBoard(load)} compare={compare} />;
}
