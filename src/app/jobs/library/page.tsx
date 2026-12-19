import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { LibraryDesk } from "@/components/jobs/library-desk";

export const metadata: Metadata = { title: "Notes library" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Opening</p>}>
      <Authed>
        <LibraryDesk />
      </Authed>
    </Suspense>
  );
}
