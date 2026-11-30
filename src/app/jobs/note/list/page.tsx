import type { Metadata } from "next";
import { Suspense } from "react";
import { Authed } from "@/app/jobs/authed";
import { ViewNotesScreen } from "@/components/jobs/view-notes";
import { Spinner } from "@/components/jobs/ui";

export const metadata: Metadata = {
  title: "View notes",
  robots: { index: false, follow: false },
};

export default function Page() {
  return (
    <Suspense fallback={<Spinner label="Opening" />}>
      <Authed>
        <ViewNotesScreen />
      </Authed>
    </Suspense>
  );
}
