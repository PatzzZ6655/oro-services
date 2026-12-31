"use client";

import { useRef, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { NextStepChecklist } from "@/components/jobs/next-step-checklist";
import { flowPillAction } from "@/components/jobs/flow-style";
import { withExclusiveAction } from "@/lib/jobs-app/action-gate";
import type { StepLogEntry } from "@/lib/jobs-app/step-log";
import { stepDefinition, suggestNextSteps, type StepJobContext } from "@/lib/jobs-app/step-library";
import { isBusiness, type Business } from "@/lib/jobs-app/types";

export function FieldStepChecklist({
  business,
  jobId,
  stepKey,
  status = "",
  vacant = false,
  record = true,
}: {
  business: string;
  jobId: string;
  stepKey: string;
  status?: string;
  vacant?: boolean;
  record?: boolean;
}) {
  const company = isBusiness(business) ? business : null;
  const [saved, setSaved] = useState<{ target: string; logId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const target = `${company}:${jobId}:${stepKey}`;
  const logId = saved?.target === target ? saved.logId : "";
  if (!company || !jobId) return null;
  const job: StepJobContext = { jobId, business: company, status, vacant };
  async function confirm() {
    if (!company || !record || logId) return;
    await withExclusiveAction(lock, async () => {
      setBusy(true);
      setError("");
      try {
        const result = await postJobs<{ log?: StepLogEntry }>("/jobs/api/job", {
          action: "appendStepLog",
          business: company,
          jobId,
          stepKey,
          outcome: "done",
          source: "field",
        });
        if (!result.log?.id) throw new Error("The step was not verified.");
        setSaved({ target, logId: result.log.id });
      } catch (reason) {
        setError(reason instanceof JobsClientError ? reason.message : "The step was not recorded. Refresh before retrying.");
      } finally {
        setBusy(false);
      }
    });
  }
  return (
    <>
      {record && !logId ? <button type="button" className={flowPillAction} disabled={busy} onClick={() => void confirm()}>{busy ? "Recording…" : `Confirm completed: ${stepDefinition(stepKey)?.label ?? stepKey}`}</button> : null}
      {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
      <NextStepChecklist business={company as Business} jobId={jobId} logId={logId} suggestion={suggestNextSteps(stepKey, job)} currentStatus={status} />
    </>
  );
}
