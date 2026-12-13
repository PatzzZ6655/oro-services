"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ActionHint } from "@/components/jobs/action-hint";
import { contactsRowText, contactsSaveConfirm, contactsSaveLabel, contactsSaveProgress } from "@/lib/job-action-hints";
import type { ContactDryRow } from "@/lib/platform/contacts/dry-run";

type Preview = { ok: true; rows: ContactDryRow[]; google: string; note: string; syncLive?: boolean; account?: string };
type SavedRow = { notionId: string; displayName: string; result: string; detail: string; status?: number };

export function ContactsPreview() {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [rowResults, setRowResults] = useState<Record<string, SavedRow>>({});

  useEffect(() => {
    void fetch("/jobs/api/contacts-preview")
      .then(async (response) => {
        const body = (await response.json()) as Preview & { message?: string };
        if (!response.ok || !body.ok) throw new Error(body.message || "The preview could not be read.");
        setPreview(body);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "The preview could not be read."));
  }, []);

  const createCount = preview?.rows.filter((row) => row.outcome === "would-create").length ?? 0;

  async function save() {
    const pending = preview?.rows.filter((row) => row.outcome === "would-create" && row.phone) ?? [];
    setSaving(true);
    setError("");
    setConfirming(false);
    setRowResults({});
    const next: Record<string, SavedRow> = {};
    try {
      for (let index = 0; index < pending.length; index += 1) {
        const row = pending[index]!;
        setProgress({ done: index + 1, total: pending.length });
        const response = await fetch("/jobs/api/contacts-preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirm: true, notionId: row.notionId }),
        });
        const body = (await response.json()) as { ok?: boolean; message?: string; result?: SavedRow };
        if (response.status === 403) throw new Error(body.message || "Saving contacts is switched off. Nothing was written.");
        const item = body.result ?? { notionId: row.notionId, displayName: row.displayName, result: "failed", detail: body.message || "Nothing was saved.", status: response.status };
        next[row.notionId] = item;
        setRowResults({ ...next });
        if (item.status === 401) break;
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Nothing was saved.");
    } finally {
      setSaving(false);
    }
  }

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
          {preview?.account ? <p className="mt-2 text-sm text-neutral-500">{preview.account}</p> : null}
          {preview?.syncLive ? (
            <div className="mt-3 flex flex-col gap-2">
              <button type="button" className="w-fit min-h-11 rounded-full border border-black px-4 text-sm font-semibold disabled:opacity-40" disabled={createCount === 0 || saving} onClick={() => setConfirming(true)}>{contactsSaveLabel}</button>
              <ActionHint id="contactsSync" />
              {progress ? <p className="text-sm text-neutral-500">{contactsSaveProgress(progress.done, progress.total)}</p> : null}
              {confirming ? (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm">{contactsSaveConfirm(createCount)}</p>
                  <button type="button" className="min-h-11 rounded-full bg-black px-4 text-sm font-semibold text-white" disabled={saving} onClick={() => void save()}>Confirm</button>
                  <button type="button" className="min-h-11 rounded-full border border-black px-4 text-sm" disabled={saving} onClick={() => setConfirming(false)}>Cancel</button>
                </div>
              ) : null}
            </div>
          ) : null}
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
                    <td className="border-b border-black px-3 py-2">{rowResults[row.notionId] ? contactsRowText(rowResults[row.notionId]) : `${row.outcome}${row.duplicate ? ` ${row.duplicate}` : ""}${row.duplicateWhere ? ` ${row.duplicateWhere}` : ""}`}</td>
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
