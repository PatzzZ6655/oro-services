import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { SweepScreen } from "@/components/jobs/sweep-screen";

export const metadata: Metadata = { title: "Document Sweep" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Loading document sweep</p>}>
      <Authed>
        <SweepScreen />
      </Authed>
    </Suspense>
  );
}
