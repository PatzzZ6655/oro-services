"use client";

import { useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import type { Business } from "@/lib/jobs-app/types";
import { ActionHint } from "@/components/jobs/action-hint";
import { flowHint, flowPillAction } from "@/components/jobs/flow-style";
import { messageSentLabel } from "@/lib/sms-message-sent";

export { messageSentLabel };

/** Records the first booking text on the Steps board. It does not change job status. */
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
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        onClick={() => void mark()}
        disabled={busy || done}
        className={`${flowPillAction} disabled:opacity-40 ${className}`}
      >
        {messageSentLabel(language)}
      </button>
      <ActionHint id="markSmsSent" />
      {note ? <span className={flowHint}>{note}</span> : null}
    </span>
  );
}
