"use client";

import { useEffect, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { NextStepChecklist } from "@/components/jobs/next-step-checklist";
import type { StepLogEntry } from "@/lib/jobs-app/step-log";
import { suggestNextSteps, type StepJobContext } from "@/lib/jobs-app/step-library";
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
  const [logId, setLogId] = useState(record ? "" : "local");
  useEffect(() => {
    if (!record || !company || !jobId) return;
    void postJobs<{ log?: StepLogEntry }>("/jobs/api/job", {
      action: "appendStepLog",
      business: company,
      jobId,
      stepKey,
      outcome: "done",
      source: "field",
    }).then((saved) => setLogId(saved.log?.id ?? "")).catch(() => undefined);
  }, [company, jobId, record, stepKey]);
  if (!company || !logId) return null;
  const job: StepJobContext = { jobId, business: company, status, vacant };
  return <NextStepChecklist business={company as Business} jobId={jobId} logId={logId} suggestion={suggestNextSteps(stepKey, job)} currentStatus={status} />;
}
