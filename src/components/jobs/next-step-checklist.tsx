"use client";

import { useEffect, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { flowCard, flowLabel, flowPillAction, flowPillDone, flowPillSkip } from "@/components/jobs/flow-style";
import { skipLabel, type NextStepSuggestion } from "@/lib/jobs-app/step-library";
import type { StepChecklistJson } from "@/lib/jobs-app/step-log";
import type { Business } from "@/lib/jobs-app/types";

export function NextStepChecklist({
  business,
  jobId,
  logId,
  suggestion,
  currentStatus,
  initialChecklist,
  newTab = false,
  refreshOnAction = false,
  onDone,
  onApplied,
}: {
  business: Business;
  jobId: string;
  logId: string;
  suggestion: NextStepSuggestion;
  currentStatus: string;
  initialChecklist?: StepChecklistJson;
  newTab?: boolean;
  refreshOnAction?: boolean;
  onDone?: () => void;
  onApplied?: (status: string) => void;
}) {
  const [status, setStatus] = useState(suggestion.defaultStatus || currentStatus);
  const [checklist, setChecklist] = useState<StepChecklistJson>(initialChecklist ?? { jobStatus: { recommended: suggestion.defaultStatus, chosen: "", skipped: false, applied: false }, items: {} });
  const [more, setMore] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const linkProps = newTab ? { target: "_blank" as const, rel: "noopener noreferrer" } : {};

  const savedChecklist = JSON.stringify(initialChecklist ?? {});

  useEffect(() => {
    setStatus(suggestion.defaultStatus || currentStatus);
    setChecklist(initialChecklist ?? { jobStatus: { recommended: suggestion.defaultStatus, chosen: "", skipped: false, applied: false }, items: {} });
    setMore(false);
    setNote("");
  }, [currentStatus, logId, savedChecklist, suggestion.defaultStatus, suggestion.stepKey]);

  async function save(next: StepChecklistJson) {
    setChecklist(next);
    if (!logId) return;
    await postJobs("/jobs/api/job", { action: "updateStepChecklist", business, jobId, logId, checklist: next }).catch(() => undefined);
  }

  async function applyStatus() {
    if (!status.trim() || busy) return;
    setBusy("status");
    setNote("");
    try {
      await postJobs("/jobs/api/job", { action: "statusApply", business, jobId, status, backward: "keep" });
      await save({ ...checklist, jobStatus: { recommended: suggestion.defaultStatus, chosen: status, skipped: false, applied: true } });
      setNote(`Status saved: ${status}`);
      onApplied?.(status);
      onDone?.();
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The status was not saved.");
    } finally {
      setBusy("");
    }
  }

  async function skipStatus() {
    await save({ ...checklist, jobStatus: { recommended: suggestion.defaultStatus, chosen: currentStatus, skipped: true, applied: false } });
    setNote("Status left unchanged.");
    if (refreshOnAction) onDone?.();
  }

  async function mark(id: string, state: "done" | "skipped") {
    await save({ ...checklist, items: { ...(checklist.items ?? {}), [id]: state } });
    if (refreshOnAction) {
      setNote(state === "done" ? "Checklist item saved." : "Checklist item skipped.");
      onDone?.();
    }
  }

  const items = more ? [...suggestion.actions, ...suggestion.moreActions] : suggestion.actions;

  return (
    <section className={flowCard}>
      <p className={flowLabel}>Next step</p>
      <p className="text-base font-semibold">{suggestion.label}</p>
      <div className="flex flex-col gap-2 rounded-2xl border border-black p-3">
        <p className="text-sm font-semibold">1. Job Status</p>
        <p className="text-sm text-neutral-600">Recommended: {suggestion.defaultStatus || currentStatus || "keep current"}</p>
        <select value={status} onChange={(event) => setStatus(event.target.value)} className="min-h-12 w-full rounded-2xl border border-black bg-white px-3 text-base">
          {suggestion.statusChoices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
        </select>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={flowPillDone} disabled={Boolean(busy)} onClick={() => void applyStatus()}>Execute</button>
          <button type="button" className={flowPillAction} onClick={() => void skipStatus()}>{skipLabel}</button>
        </div>
      </div>
      <ol className="flex flex-col gap-3">
        {items.map((action, index) => {
          const state = checklist.items?.[action.id] ?? "pending";
          return (
            <li key={action.id} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
              <p className={`text-sm font-semibold ${action.muted ? "text-neutral-500" : ""}`}>{index + 2}. {action.label}</p>
              {action.muteReason ? <p className="text-xs text-neutral-500">{action.muteReason}</p> : null}
              <div className="flex flex-wrap gap-2">
                {action.muted ? (
                  <span className={flowPillSkip}>No email ({skipLabel})</span>
                ) : (
                  <a href={action.href} className={flowPillDone} onClick={() => void mark(action.id, "done")} {...linkProps}>Execute</a>
                )}
                <button type="button" className={flowPillAction} onClick={() => void mark(action.id, "skipped")}>{skipLabel}</button>
                {state !== "pending" ? <span className={state === "done" ? flowPillDone : flowPillSkip}>{state === "done" ? "Done" : skipLabel}</span> : null}
              </div>
            </li>
          );
        })}
      </ol>
      <button type="button" className={flowPillAction} onClick={() => setMore((value) => !value)}>{more ? "Hide more actions" : "+ More actions"}</button>
      {note ? <p className="text-sm font-semibold">{note}</p> : null}
    </section>
  );
}
