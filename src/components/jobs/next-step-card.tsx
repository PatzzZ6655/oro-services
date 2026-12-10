"use client";

import { useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { JobsLink } from "@/components/jobs/ui";
import type { Business } from "@/lib/jobs-app/types";
import type { JobNextView } from "@/lib/jobs-app/next-step";

function whenLabel(value: string): string {
  const date = new Date(value);
  if (!value.trim() || !Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function NextStepCard({ view, jobId = "", business, onSent }: { view: JobNextView; jobId?: string; business?: Business; onSent?: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (view.items.length === 0 && !view.action) return null;
  const sms = view.items.find((item) => item.id === "sms" && item.state === "next");

  async function markSent() {
    if (!jobId || !business || busy) return;
    setBusy(true);
    setNote("");
    try {
      await postJobs("/jobs/api/job", { action: "firstBookingSent", business, jobId });
      onSent?.();
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The text was not marked sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-black p-4">
      <p className="text-sm">Next step</p>
      {view.action ? <JobsLink href={view.action.href}>{view.action.label}</JobsLink> : <p className="text-base">Nothing further to do here.</p>}
      <ul className="flex flex-col gap-2">
        {view.items.map((item) => {
          const when = item.state === "done" ? whenLabel(item.when) : "";
          const on = item.state === "done" || item.state === "next";
          return (
            <li key={item.id} className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex min-h-8 items-center rounded-full border border-black px-3 text-sm ${on ? "bg-black text-white" : "bg-white text-black"}`}>
                {item.state === "done" ? "✓ " : ""}
                {item.label}
                {when ? ` · ${when}` : ""}
              </span>
              {item.id === "sms" && sms && jobId && business ? (
                <button type="button" onClick={() => void markSent()} disabled={busy} className="min-h-8 rounded-full border border-black px-3 text-sm font-semibold">
                  {busy ? "Saving" : "✓ Mark as sent"}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {note ? <p className="text-sm">{note}</p> : null}
    </section>
  );
}
