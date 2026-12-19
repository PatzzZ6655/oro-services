import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { DocList } from "@/components/jobs/doc-list";

export const metadata: Metadata = { title: "Quotes" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Loading quotes</p>}>
      <Authed>
        <DocList kind="quote" />
      </Authed>
    </Suspense>
  );
}
