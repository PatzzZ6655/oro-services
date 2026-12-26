import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { WorkbenchScreen } from "@/components/jobs/workbench-screen";

export const metadata: Metadata = { title: "Workbench" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Loading workbench</p>}>
      <Authed>
        <WorkbenchScreen />
      </Authed>
    </Suspense>
  );
}
