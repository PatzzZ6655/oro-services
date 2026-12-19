import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { DeskList } from "@/components/jobs/desk-list";

export const metadata: Metadata = { title: "Jobs" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Loading jobs</p>}>
      <Authed>
        <DeskList />
      </Authed>
    </Suspense>
  );
}
