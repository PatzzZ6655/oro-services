import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { PlumbingReportBuilder } from "@/components/jobs/plumbing-report-builder";

export const metadata: Metadata = { title: "Plumbing Report Builder" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Loading plumbing report builder</p>}>
      <Authed>
        <PlumbingReportBuilder />
      </Authed>
    </Suspense>
  );
}
