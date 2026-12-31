"use client";

import { useMemo, useRef, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { NextStepChecklist } from "@/components/jobs/next-step-checklist";
import { flowCard, flowLabel, flowPillAction, flowPillDone, flowPillLater, flowPillSkip } from "@/components/jobs/flow-style";
import { boardRows, type InferredStepFacts, type StepLogEntry } from "@/lib/jobs-app/step-log";
import { boardStepKeys, skipLabel, stepLibrary, suggestNextSteps, type StepJobContext, type StepOutcome } from "@/lib/jobs-app/step-library";
import { deskStepChangeNote, type DeskStepChange } from "@/lib/jobs-app/desk-steps";
import { withExclusiveAction } from "@/lib/jobs-app/action-gate";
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
  onLogged?: (logged: { logId: string; stepKey: string; outcome: StepOutcome }) => void;
  hideChecklist?: boolean;
}) {
  const keys = useMemo(() => boardStepKeys(job), [job]);
  const rows = useMemo(() => boardRows({ jobId, business, stepKeys: keys, logs, inferred }), [business, inferred, jobId, keys, logs]);
  const [openKey, setOpenKey] = useState("");
  const [historyKey, setHistoryKey] = useState("");
  const [checklist, setChecklist] = useState<{ logId: string; stepKey: string } | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const actionLock = useRef(false);

  async function logStep(stepKey: string, outcome: StepOutcome) {
    await withExclusiveAction(actionLock, async () => {
      setError("");
      setNote("");
      setSaving(true);
      try {
        const saved = await postJobs<{ log?: StepLogEntry }>("/jobs/api/job", {
          action: "appendStepLog",
          business,
          jobId,
          stepKey,
          outcome,
          source: job.vacant ? "vacant" : "manual",
        });
        if (!saved.log) throw new Error("The saved step could not be verified.");
        onLogged?.({ logId: saved.log.id, stepKey, outcome });
        if (outcome === "done") setChecklist({ logId: saved.log.id, stepKey });
        const change = outcome === "skipped" ? "skip" : "log";
        setNote(deskStepChangeNote(change));
        setOpenKey("");
        setShowRecorded(true);
        onChanged?.(change);
      } catch (reason) {
        setError(reason instanceof JobsClientError ? reason.message : "The step was not verified. Refresh before retrying.");
      } finally {
        setSaving(false);
      }
    });
  }

  async function undo(id: string) {
    if (id.startsWith("inferred:")) return;
    await withExclusiveAction(actionLock, async () => {
      setError("");
      setNote("");
      setSaving(true);
      try {
        await postJobs("/jobs/api/job", { action: "undoStepLog", business, jobId, logId: id });
        setNote(deskStepChangeNote("undo"));
        onChanged?.("undo");
      } catch (reason) {
        setError(reason instanceof JobsClientError ? reason.message : "The step was not undone.");
      } finally {
        setSaving(false);
      }
    });
  }

  const extra = stepLibrary.filter((step) => !rows.some((row) => row.stepKey === step.key));
  const recorded = rows.filter((row) => row.latest && (row.done || row.skipped) && !row.snapshotOutcomeLabel).sort((a, b) => (b.latest?.recordedAt ?? "").localeCompare(a.latest?.recordedAt ?? ""));
  const pending = rows.filter((row) => !recorded.includes(row));
  const [showRecorded, setShowRecorded] = useState(false);

  return (
    <section className={flowCard} aria-busy={saving}>
      <p className={flowLabel}>Steps</p>
      <p className="text-sm text-neutral-600">Record an actual outcome. Opening an action does not mark it complete.</p>
      {recorded.length ? <button type="button" aria-expanded={showRecorded} className={flowPillAction} onClick={() => setShowRecorded((value) => !value)}>{showRecorded ? "Hide completed history" : "Completed / skipped history"} ({recorded.length})</button> : null}
      {saving ? <p role="status" className="text-sm text-neutral-600">Saving…</p> : note ? <p role="status" className="text-sm font-medium text-emerald-800">{note}</p> : null}
      <ul className="flex flex-col gap-3">
        {[...(showRecorded ? recorded : []), ...pending].map((row) => {
          const chip = row.skipped ? flowPillSkip : row.done ? flowPillDone : flowPillLater;
          const text = `${row.done ? "✓ " : ""}${row.label}${row.count > 1 ? ` ×${row.count}` : ""}`;
          return (
            <li key={row.stepKey} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={chip} aria-expanded={openKey === row.stepKey} onClick={() => setOpenKey(openKey === row.stepKey ? "" : row.stepKey)}>{text}</button>
                {row.latest ? <span className="text-xs text-neutral-600">{row.outcomeLabel}{row.inferred ? " · From job record" : ""}</span> : null}
                {row.snapshotOutcomeLabel ? <span className="text-xs text-amber-900">Job record: {row.snapshotOutcomeLabel} · Review difference</span> : null}
                {row.latest ? (
                  <button type="button" className={flowPillAction} onClick={() => setHistoryKey(historyKey === row.stepKey ? "" : row.stepKey)}>History</button>
                ) : null}
                {row.latest && !row.inferred ? (
                  <button type="button" className={`${flowPillAction} disabled:opacity-40`} disabled={saving} onClick={() => void undo(row.latest!.id)}>Undo</button>
                ) : null}
              </div>
              {openKey === row.stepKey ? (
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={`${flowPillDone} disabled:opacity-40`} disabled={saving} onClick={() => void logStep(row.stepKey, "done")}>Confirm completed</button>
                  {(/contact|no_answer_access/.test(row.stepKey) && row.stepKey !== "confirm_job") ? <button type="button" className={`${flowPillAction} disabled:opacity-40`} disabled={saving} onClick={() => void logStep(row.stepKey, "no_answer")}>No answer</button> : null}
                  <button type="button" className={`${flowPillAction} disabled:opacity-40`} disabled={saving} onClick={() => void logStep(row.stepKey, "skipped")}>{skipLabel}</button>
                </div>
              ) : null}
              {historyKey === row.stepKey ? (
                <ol className="flex flex-col gap-1 text-sm text-neutral-600">
                  {row.history.map((entry) => (
                    <li key={entry.id}>{entry.recordedAt ? entry.recordedAt.slice(0, 16).replace("T", " ") : "Time not recorded"} · {entry.outcome}{entry.appointmentAt ? ` · Appointment ${entry.appointmentAt.slice(0, 16).replace("T", " ")}` : ""} · {entry.id.startsWith("inferred:") ? "job record" : entry.source}{entry.contactLabel ? ` · ${entry.contactLabel}` : ""}</li>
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
              <button type="button" className={`${flowPillDone} disabled:opacity-40`} disabled={saving} onClick={() => void logStep(step.key, "done")}>Confirm completed</button>
              <button type="button" className={`${flowPillAction} disabled:opacity-40`} disabled={saving} onClick={() => void logStep(step.key, "skipped")}>{skipLabel}</button>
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
      {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
    </section>
  );
}
