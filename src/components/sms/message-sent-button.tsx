"use client";

import { useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import type { Business } from "@/lib/jobs-app/types";
import { ActionHint } from "@/components/jobs/action-hint";
import { messageSentLabel } from "@/lib/sms-message-sent";

export { messageSentLabel };

/** The only control that records the first booking text. Opening Messages does not. */
export function MessageSentButton({
  language,
  business,
  jobId,
  phone = "",
  name = "",
  onSent,
  className = "",
}: {
  language: "en" | "zh";
  business: Business;
  jobId: string;
  phone?: string;
  name?: string;
  onSent?: () => void;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [note, setNote] = useState("");

  async function mark() {
    if (busy || done) return;
    setBusy(true);
    setNote("");
    try {
      await postJobs("/jobs/api/job", { action: "firstBookingSent", business, jobId, phone, name });
      setDone(true);
      onSent?.();
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The text was not marked sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex flex-col gap-1">
      <button
        type="button"
        onClick={() => void mark()}
        disabled={busy || done}
        className={`min-h-11 rounded-full border border-black px-4 text-sm font-semibold disabled:opacity-40 ${className}`}
      >
        {messageSentLabel(language)}
      </button>
      <ActionHint id="markSmsSent" />
      {note ? <span className="text-sm">{note}</span> : null}
    </span>
  );
}
