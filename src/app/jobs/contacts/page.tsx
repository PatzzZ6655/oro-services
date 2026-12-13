import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { ContactsPreview } from "@/components/jobs/contacts-preview";

export const metadata: Metadata = { title: "Contact preview" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-6 py-16 text-base">Opening</p>}>
      <Authed>
        <ContactsPreview />
      </Authed>
    </Suspense>
  );
}
