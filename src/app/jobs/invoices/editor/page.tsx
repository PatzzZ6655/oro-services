import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import Link from "next/link";
import { WorkspaceFrame } from "@/components/jobs/desk-nav";

export const metadata: Metadata = { title: "Tax Invoice Editor" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Loading invoice editor</p>}>
      <Authed>
        <WorkspaceFrame current="invoices">
          <main className="mx-auto max-w-2xl space-y-4 px-5 py-8">
            <h1 className="text-xl font-semibold">Create a Tax Invoice from its work order</h1>
            <p>The previous standalone calculator used earlier example rates and has been retired. Open the verified work order to create or review an invoice. The service-library calculator remains a preview until formally enabled. Existing invoices and PDFs are unchanged.</p>
            <Link href="/jobs/list" className="inline-flex min-h-11 items-center rounded-lg bg-black px-4 font-semibold text-white">Choose work order</Link>
            <Link href="/jobs/invoices" className="block text-sm font-semibold underline">Back to Tax Invoices</Link>
          </main>
        </WorkspaceFrame>
      </Authed>
    </Suspense>
  );
}
