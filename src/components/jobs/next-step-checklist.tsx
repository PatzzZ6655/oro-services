"use client";

import { useEffect, useRef, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { StatusCatchUp } from "@/components/jobs/status-catch-up";
import { flowCard, flowLabel, flowPillAction, flowPillDone, flowPillNext, flowPillSkip } from "@/components/jobs/flow-style";
import { skipLabel, type NextStepSuggestion } from "@/lib/jobs-app/step-library";
import { withExclusiveAction } from "@/lib/jobs-app/action-gate";
import { persistableStepLogId, type StepChecklistJson } from "@/lib/jobs-app/step-log";
import { statusDisplayLabel } from "@/lib/jobs-app/status-display";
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
  const [checklist, setChecklist] = useState<StepChecklistJson>(initialChecklist ?? { items: {} });
  const [more, setMore] = useState(false);
  const [shownStatus, setShownStatus] = useState(currentStatus);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState("");
  const actionLock = useRef(false);
  const hasLog = persistableStepLogId(logId);
  const linkProps = newTab ? { target: "_blank" as const, rel: "noopener noreferrer" } : {};
  const savedChecklist = JSON.stringify(initialChecklist ?? {});
  useEffect(() => {
    setChecklist(initialChecklist ?? { items: {} });
    setMore(false);
    setNote("");
  }, [business, jobId, logId, savedChecklist, suggestion.stepKey]);

  useEffect(() => setShownStatus(currentStatus), [business, jobId, currentStatus]);

  async function save(next: StepChecklistJson): Promise<boolean> {
    if (!hasLog) return false;
    try {
      await postJobs("/jobs/api/job", { action: "updateStepChecklist", business, jobId, logId, checklist: next });
      setChecklist(next);
      return true;
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The checklist was not saved. Refresh before retrying.");
      return false;
    }
  }

  async function mark(id: string, state: "done" | "skipped") {
    await withExclusiveAction(actionLock, async () => {
      setBusy(id);
      setNote("");
      try {
        if (!await save({ ...checklist, items: { ...(checklist.items ?? {}), [id]: state } })) return;
        setNote(state === "done" ? "Checklist item saved." : "Checklist item skipped.");
        if (refreshOnAction) onDone?.();
      } finally {
        setBusy("");
      }
    });
  }

  // The shared status flow previews both missing steps and backwards changes.
  // A status update never manufactures a completed step log.
  async function recordStatus(status: string) {
    setShownStatus(status);
    onApplied?.(status);
    if (hasLog) {
      await withExclusiveAction(actionLock, async () => {
        setBusy("status");
        try {
          const saved = await save({ ...checklist, jobStatus: { recommended: suggestion.defaultStatus, chosen: status, skipped: false, applied: true } });
          setNote(saved ? "Status saved." : "Status saved, but the checklist update was not verified. Refresh before retrying.");
        } finally {
          setBusy("");
        }
      });
    } else setNote("Status saved. No step completion was recorded.");
    onDone?.();
  }

  const allItems = [...suggestion.actions, ...suggestion.moreActions];
  const primary = suggestion.actions.find((action) => !action.muted && (checklist.items?.[action.id] ?? "pending") === "pending");
  const items = more ? allItems : primary ? [primary] : [];
  return (
    <section className={flowCard} aria-busy={Boolean(busy)}>
      <p className={flowLabel}>Next step</p>
      <p className="text-base font-semibold">{suggestion.label}</p>
      <p className="text-sm text-neutral-600">Opening an action does not record completion. Confirm only after the action actually happened.</p>
      {!hasLog ? <p className="text-xs text-neutral-600">Suggestions only. To record an outcome, use the work order's Steps history.</p> : null}
      <ol className="flex flex-col gap-2">
        {items.map((action) => {
          const state = checklist.items?.[action.id] ?? "pending";
          return (
            <li key={action.id} className="flex flex-col gap-2 rounded-xl border border-neutral-200 p-3">
              <p className={`text-sm font-semibold ${action.muted ? "text-neutral-500" : ""}`}>{action.label}</p>
              {action.muteReason ? <p className="text-xs text-neutral-500">{action.muteReason}</p> : null}
              <div className="flex flex-wrap gap-2">
                {action.muted ? <span className={flowPillSkip}>No email ({skipLabel})</span> :
                  <a href={action.href} className={action.id === primary?.id ? flowPillNext : flowPillAction} {...linkProps}>Open {action.label}</a>}
                {hasLog && state === "pending" && !action.muted ? (
                  <button type="button" className={flowPillAction} disabled={Boolean(busy)} onClick={() => void mark(action.id, "done")}>Confirm completed</button>
                ) : null}
                {hasLog && state === "pending" ? <button type="button" className={flowPillAction} disabled={Boolean(busy)} onClick={() => void mark(action.id, "skipped")}>{skipLabel}</button> : null}
                {state !== "pending" ? <span className={state === "done" ? flowPillDone : flowPillSkip}>{state === "done" ? "Marked done" : skipLabel}</span> : null}
              </div>
            </li>
          );
        })}
      </ol>
      {allItems.length > items.length || more ? <button type="button" aria-expanded={more} className={flowPillAction} onClick={() => setMore((value) => !value)}>{more ? "Hide other actions" : "Other actions"}</button> : null}
      <details className="rounded-xl border border-neutral-200 p-3">
        <summary className="min-h-11 cursor-pointer font-semibold">Change status</summary>
        <p className="mb-2 text-sm text-neutral-600">Current: {statusDisplayLabel(shownStatus) || "Needs review"}</p>
        {suggestion.defaultStatus && suggestion.defaultStatus !== shownStatus ? <p className="mb-2 text-sm text-neutral-600">Suggested: {statusDisplayLabel(suggestion.defaultStatus)}</p> : null}
        <StatusCatchUp business={business} jobId={jobId} from={shownStatus} onSaved={(status) => void recordStatus(status)} tone="desk" />
      </details>
      {busy ? <p role="status" className="text-sm text-neutral-600">Saving…</p> : note ? <p role="status" className="text-sm font-semibold">{note}</p> : null}
    </section>
  );
}
