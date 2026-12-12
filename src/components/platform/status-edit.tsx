"use client";

import { useEffect, useState } from "react";
import { ActionHint } from "@/components/jobs/action-hint";
import { exactStatus } from "@/lib/job-status/edit";
import { statusPickerLists } from "@/lib/job-status/common-status";
import type { BusinessId } from "@/lib/job-status/map";

export function StatusEditor({
  jobId,
  business,
  status,
  phone,
  onSaved,
}: {
  jobId: string;
  business: BusinessId;
  status: string;
  phone: string;
  onSaved: (label: string) => void;
}) {
  const lists = statusPickerLists(business);
  const [sub, setSub] = useState(exactStatus(business, status) ?? "");
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const chosen = exactStatus(business, sub);

  useEffect(() => {
    setSub(exactStatus(business, status) ?? "");
    setConfirming(false);
  }, [status, business]);

  async function save() {
    if (!chosen) return;
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/internal/platform/jobs/status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId, business, from: status, to: chosen, phone }),
      });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; label?: string } | null;
      if (!response.ok || !body?.ok) {
        setMessage(body?.message || "The status could not be saved.");
        setConfirming(false);
        return;
      }
      onSaved(body.label || chosen);
      setConfirming(false);
      setMessage("Saved.");
    } catch {
      setMessage("The status could not be saved.");
      setConfirming(false);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <p className="text-xs font-semibold text-slate-500">Change status</p>
      <label className="block text-sm font-medium text-slate-700">
        Status
        <select value={lists.common.includes(sub) ? sub : ""} onChange={(event) => { setSub(event.target.value); setConfirming(false); setMessage(""); }} className="mt-1 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm">
          <option value="">Choose</option>
          {lists.common.map((label) => (
            <option key={label} value={label}>{label}</option>
          ))}
        </select>
      </label>
      <label className="block text-sm font-medium text-slate-700">
        More
        <select value={lists.more.includes(sub) ? sub : ""} onChange={(event) => { setSub(event.target.value); setConfirming(false); setMessage(""); }} className="mt-1 min-h-12 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm">
          <option value="">More</option>
          {lists.more.map((label) => (
            <option key={label} value={label}>{label}</option>
          ))}
        </select>
      </label>
      {confirming && chosen ? (
        <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
          <p className="text-sm font-semibold text-amber-950">Save this status as “{chosen}”?</p>
          <div className="flex gap-2">
            <button type="button" disabled={pending} onClick={() => void save()} className="min-h-11 rounded-xl bg-brand-navy px-4 text-sm font-semibold text-white disabled:opacity-60">
              {pending ? "Saving…" : "Save status"}
            </button>
            <ActionHint id="statusSave" />
            <button type="button" disabled={pending} onClick={() => setConfirming(false)} className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800">
              Back
            </button>
          </div>
        </div>
      ) : (
        <button type="button" disabled={!chosen || chosen === status} onClick={() => setConfirming(true)} className="min-h-11 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-800 disabled:opacity-50">
          Review status
        </button>
      )}
      {message ? <p className="text-sm text-slate-700" role="status">{message}</p> : null}
    </div>
  );
}
