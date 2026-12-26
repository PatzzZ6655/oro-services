import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { InvoiceEditor } from "@/components/jobs/invoice-editor";

export const metadata: Metadata = { title: "Tax Invoice Editor" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Loading invoice editor</p>}>
      <Authed>
        <InvoiceEditor />
      </Authed>
    </Suspense>
  );
}
