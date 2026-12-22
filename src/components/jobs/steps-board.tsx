"use client";

import { useMemo, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { NextStepChecklist } from "@/components/jobs/next-step-checklist";
import { flowCard, flowLabel, flowPillAction, flowPillDone, flowPillLater, flowPillSkip } from "@/components/jobs/flow-style";
import { boardRows, type InferredStepFacts, type StepLogEntry } from "@/lib/jobs-app/step-log";
import { boardStepKeys, skipLabel, stepLibrary, suggestNextSteps, type StepJobContext } from "@/lib/jobs-app/step-library";
import type { DeskStepChange } from "@/lib/jobs-app/desk-steps";
import type { Business } from "@/lib/jobs-app/types";

export function StepsBoard({
  business,
  jobId,
  job,
  logs,
  inferred,
  onChanged,
  onLogged,
  hideChecklist = false,
}: {
  business: Business;
  jobId: string;
  job: StepJobContext;
  logs: StepLogEntry[];
  inferred: InferredStepFacts;
  onChanged?: (change?: DeskStepChange) => void;
  onLogged?: (logged: { logId: string; stepKey: string; outcome: "done" | "skipped" }) => void;
  hideChecklist?: boolean;
}) {
  const keys = useMemo(() => boardStepKeys(job), [job]);
  const rows = useMemo(() => boardRows({ jobId, business, stepKeys: keys, logs, inferred }), [business, inferred, jobId, keys, logs]);
  const [openKey, setOpenKey] = useState("");
  const [historyKey, setHistoryKey] = useState("");
  const [checklist, setChecklist] = useState<{ logId: string; stepKey: string } | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);

  async function logStep(stepKey: string, outcome: "done" | "skipped") {
    setError("");
    try {
      const saved = await postJobs<{ log?: StepLogEntry }>("/jobs/api/job", {
        action: "appendStepLog",
        business,
        jobId,
        stepKey,
        outcome,
        source: job.vacant ? "vacant" : "manual",
      });
      if (saved.log) onLogged?.({ logId: saved.log.id, stepKey, outcome });
      if (outcome === "done" && saved.log) setChecklist({ logId: saved.log.id, stepKey });
      onChanged?.(outcome === "skipped" ? "skip" : "log");
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The step was not recorded.");
    }
  }

  async function undo(id: string) {
    if (id.startsWith("inferred:")) return;
    setError("");
    try {
      await postJobs("/jobs/api/job", { action: "undoStepLog", business, jobId, logId: id });
      onChanged?.("undo");
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The step was not undone.");
    }
  }

  const extra = stepLibrary.filter((step) => !keys.includes(step.key));

  return (
    <section className={flowCard}>
      <p className={flowLabel}>Steps</p>
      <p className="text-sm text-neutral-600">A record of what happened. Skipping never blocks the job.</p>
      <ul className="flex flex-col gap-3">
        {rows.map((row) => {
          const chip = row.skipped ? flowPillSkip : row.done ? flowPillDone : flowPillLater;
          const text = row.skipped ? `${skipLabel} · ${row.label}` : `${row.done ? "✓ " : ""}${row.label}${row.count > 1 ? ` ×${row.count}` : ""}`;
          return (
            <li key={row.stepKey} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={chip} onClick={() => setOpenKey(openKey === row.stepKey ? "" : row.stepKey)}>{text}</button>
                {row.count > 1 ? (
                  <button type="button" className={flowPillAction} onClick={() => setHistoryKey(historyKey === row.stepKey ? "" : row.stepKey)}>History</button>
                ) : null}
                {row.latest && !row.inferred ? (
                  <button type="button" className={flowPillAction} onClick={() => void undo(row.latest!.id)}>Undo</button>
                ) : null}
              </div>
              {openKey === row.stepKey ? (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={flowPillDone} onClick={() => void logStep(row.stepKey, "done")}>Log</button>
                  <button type="button" className={flowPillAction} onClick={() => void logStep(row.stepKey, "skipped")}>{skipLabel}</button>
                </div>
              ) : null}
              {historyKey === row.stepKey ? (
                <ol className="flex flex-col gap-1 text-sm text-neutral-600">
                  {row.history.map((entry) => (
                    <li key={entry.id}>{entry.recordedAt.slice(0, 16).replace("T", " ")} · {entry.outcome} · {entry.source}{entry.contactLabel ? ` · ${entry.contactLabel}` : ""}</li>
                  ))}
                </ol>
              ) : null}
            </li>
          );
        })}
      </ul>
      <button type="button" className={flowPillAction} onClick={() => setMore((value) => !value)}>{more ? "Hide more steps" : "+ More steps"}</button>
      {more ? (
        <ul className="flex flex-col gap-2">
          {extra.map((step) => (
            <li key={step.key} className="flex flex-wrap items-center gap-2">
              <span className={flowPillLater}>{step.label}</span>
              <button type="button" className={flowPillDone} onClick={() => void logStep(step.key, "done")}>Log</button>
              <button type="button" className={flowPillAction} onClick={() => void logStep(step.key, "skipped")}>{skipLabel}</button>
            </li>
          ))}
        </ul>
      ) : null}
      {checklist && !hideChecklist ? (
        <NextStepChecklist
          business={business}
          jobId={jobId}
          logId={checklist.logId}
          suggestion={suggestNextSteps(checklist.stepKey, job)}
          currentStatus={job.status}
          onDone={onChanged}
        />
      ) : null}
      {error ? <p className="text-sm">{error}</p> : null}
    </section>
  );
}
