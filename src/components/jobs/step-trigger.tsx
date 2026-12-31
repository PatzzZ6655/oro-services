"use client";

import { useEffect, useRef, useState } from "react";
import { withExclusiveAction } from "@/lib/jobs-app/action-gate";
import { NextStepChecklist } from "@/components/jobs/next-step-checklist";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { flowCard, flowPillAction, flowPillDone } from "@/components/jobs/flow-style";
import { skipLabel, suggestNextSteps, type StepJobContext, type StepSource } from "@/lib/jobs-app/step-library";
import type { StepLogEntry } from "@/lib/jobs-app/step-log";
import type { Business } from "@/lib/jobs-app/types";

const callPrefix = "oro.callReturn.";

export function writeCallPending(jobId: string, business: string): void {
  try {
    sessionStorage.setItem(`${callPrefix}${jobId.replace(/-/g, "")}`, JSON.stringify({ jobId, business, at: new Date().toISOString() }));
  } catch {
    // A private window still places the call.
  }
}

export function readCallPending(jobId: string): { jobId: string; business: string } | null {
  try {
    const raw = sessionStorage.getItem(`${callPrefix}${jobId.replace(/-/g, "")}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { jobId?: string; business?: string };
    if (!parsed.jobId || !parsed.business) return null;
    return { jobId: parsed.jobId, business: parsed.business };
  } catch {
    return null;
  }
}

export function clearCallPending(jobId: string): void {
  try {
    sessionStorage.removeItem(`${callPrefix}${jobId.replace(/-/g, "")}`);
  } catch {
    // Ignore.
  }
}

export function StepTriggerPrompt({
  business,
  jobId,
  job,
  stepKey,
  source,
  title,
  outcomes,
  onSkip,
  onRecorded,
}: {
  business: Business;
  jobId: string;
  job: StepJobContext;
  stepKey: string;
  source: StepSource;
  title: string;
  outcomes: { id: string; label: string; stepKey?: string }[];
  onSkip?: () => void;
  onRecorded?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [logged, setLogged] = useState<{ logId: string; stepKey: string } | null>(null);

  async function choose(outcome: { id: string; label: string; stepKey?: string }) {
    await withExclusiveAction(lock, async () => {
      setBusy(true);
      setError("");
      try {
        const key = outcome.stepKey || stepKey;
        const saved = await postJobs<{ log?: StepLogEntry }>("/jobs/api/job", {
          action: "appendStepLog",
          business,
          jobId,
          stepKey: key,
          outcome: outcome.id,
          source,
        });
        if (!saved.log?.id) throw new Error("The step was not verified.");
        setLogged({ logId: saved.log.id, stepKey: key });
        onRecorded?.();
      } catch (reason) {
        setError(reason instanceof JobsClientError ? reason.message : "The step was not recorded.");
      } finally {
        setBusy(false);
      }
    });
  }

  if (logged) {
    return (
      <NextStepChecklist
        business={business}
        jobId={jobId}
        logId={logged.logId}
        suggestion={suggestNextSteps(logged.stepKey, job)}
        currentStatus={job.status}
      />
    );
  }

  return (
    <section className={flowCard}>
      <p className="text-base font-semibold">{title}</p>
      <div className="flex flex-wrap gap-2">
        {outcomes.map((outcome) => (
          <button key={outcome.id} type="button" className={flowPillDone} disabled={busy} onClick={() => void choose(outcome)}>{outcome.label}</button>
        ))}
        <button type="button" className={flowPillAction} disabled={busy} onClick={onSkip}>{skipLabel}</button>
      </div>
      {error ? <p className="text-sm">{error}</p> : null}
    </section>
  );
}

export function CallReturnPrompt({
  business,
  jobId,
  job,
}: {
  business: Business;
  jobId: string;
  job: StepJobContext;
}) {
  const [openFor, setOpenFor] = useState("");
  const key = `${business}:${jobId}`;
  useEffect(() => {
    const reveal = () => {
      const pending = readCallPending(jobId);
      if (pending?.business === business && pending.jobId.replace(/-/g, "") === jobId.replace(/-/g, "")) setOpenFor(key);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reveal();
    };
    reveal();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", reveal);
    window.addEventListener("focus", reveal);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", reveal);
      window.removeEventListener("focus", reveal);
    };
  }, [business, jobId, key]);
  if (openFor !== key) return null;
  return (
    <StepTriggerPrompt
      key={key}
      business={business}
      jobId={jobId}
      job={job}
      stepKey="first_contact_call"
      source="call"
      title="Log this call?"
      outcomes={[
        { id: "done", label: "Spoke" },
        { id: "no_answer", label: "No answer", stepKey: "no_answer_access" },
        { id: "booked", label: "Booked", stepKey: "book_1" },
      ]}
      onRecorded={() => clearCallPending(jobId)}
      onSkip={() => {
        clearCallPending(jobId);
        setOpenFor("");
      }}
    />
  );
}
