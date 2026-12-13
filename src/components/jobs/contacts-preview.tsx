"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ActionHint } from "@/components/jobs/action-hint";
import type { ContactDryRow } from "@/lib/platform/contacts/dry-run";

type Preview = { ok: true; rows: ContactDryRow[]; google: string; note: string };

export function ContactsPreview() {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void fetch("/jobs/api/contacts-preview")
      .then(async (response) => {
        const body = (await response.json()) as Preview & { message?: string };
        if (!response.ok || !body.ok) throw new Error(body.message || "The preview could not be read.");
        setPreview(body);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "The preview could not be read."));
  }, []);

  return (
    <>
      <p className="px-6 py-16 text-base min-[1100px]:hidden">Open this list on a desktop screen.</p>
      <div className="hidden min-h-screen flex-col min-[1100px]:flex">
        <header className="flex items-center justify-between gap-4 border-b border-black px-6 py-4">
          <div className="flex items-center gap-4">
            <Link href="/jobs/list" className="text-sm font-semibold underline">Quotes and invoices</Link>
            <h1 className="text-2xl font-semibold">Contact preview</h1>
          </div>
        </header>
        <div className="border-b border-black px-6 py-3">
          <ActionHint id="contactsPreview" />
          {preview?.note ? <p className="mt-1 text-sm text-neutral-600">{preview.note}</p> : null}
        </div>
        {error ? <p className="px-6 py-3 text-base">{error}</p> : null}
        {preview === null && !error ? <p className="px-6 py-6 text-base">Loading</p> : null}
        {preview && preview.rows.length === 0 ? <p className="px-6 py-6 text-base">No recent job contacts.</p> : null}
        {preview && preview.rows.length > 0 ? (
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full border-separate border-spacing-0 text-left text-sm">
              <thead>
                <tr>
                  {["Name", "Phone", "Email", "Business", "Result"].map((heading) => (
                    <th key={heading} className="sticky top-0 border-b border-black bg-white px-3 py-2 font-semibold">{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.notionId}>
                    <td className="border-b border-black px-3 py-2">{row.displayName}</td>
                    <td className="border-b border-black px-3 py-2">{row.phone || "No mobile"}</td>
                    <td className="border-b border-black px-3 py-2">{row.email}</td>
                    <td className="border-b border-black px-3 py-2">{row.business}</td>
                    <td className="border-b border-black px-3 py-2">{row.outcome}{row.duplicate ? ` ${row.duplicate}` : ""}{row.duplicateWhere ? ` ${row.duplicateWhere}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </>
  );
}
