"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { NextStepChecklist } from "@/components/jobs/next-step-checklist";
import { StepsBoard } from "@/components/jobs/steps-board";
import type { DeskRow } from "@/lib/jobs-app/desk-list";
import {
  deskDefaultChecklist,
  deskInferredFacts,
  deskStepChangeNote,
  deskStepJobContext,
  deskStepLogs,
  type DeskChecklistFocus,
  type DeskStepChange,
  type DeskStepDetail,
} from "@/lib/jobs-app/desk-steps";
import { liveStepLogs } from "@/lib/jobs-app/step-log";
import { suggestNextSteps } from "@/lib/jobs-app/step-library";

export function DeskStepsPanel({
  row,
  onNote,
  onRefresh,
  onStatus,
  onJobPatch,
}: {
  row: DeskRow;
  onNote?: (note: string) => void;
  onRefresh?: () => void;
  onStatus?: (jobId: string, status: string) => void;
  onJobPatch?: (jobId: string, patch: Partial<DeskRow>) => void;
}) {
  const [detail, setDetail] = useState<DeskStepDetail | null>(null);
  const [logged, setLogged] = useState<DeskChecklistFocus | null>(null);
  const [feedback, setFeedback] = useState("");
  const [loadError, setLoadError] = useState("");
  const rowRef = useRef(row);
  const onStatusRef = useRef(onStatus);
  const onJobPatchRef = useRef(onJobPatch);
  rowRef.current = row;
  onStatusRef.current = onStatus;
  onJobPatchRef.current = onJobPatch;

  const reload = useCallback(async () => {
    const current = rowRef.current;
    const loaded = await postJobs<DeskStepDetail & { ok?: boolean; job?: DeskStepDetail["job"] }>("/jobs/api/job", {
      action: "load",
      business: current.business,
      jobId: current.jobId,
    });
    const next: DeskStepDetail = { job: loaded.job, family: loaded.family };
    setDetail(next);
    setLoadError("");
    const job = next.job;
    if (!job) return next;
    if (job.status) onStatusRef.current?.(current.jobId, job.status);
    onJobPatchRef.current?.(current.jobId, {
      status: job.status || current.status,
      scheduled: job.scheduled ?? current.scheduled,
      keysCollectedAt: job.keysCollectedAt ?? current.keysCollectedAt,
      firstBookingAt: job.firstBookingAt ?? current.firstBookingAt,
      stepLogs: job.stepLogs ?? current.stepLogs,
      departedOn: (job.departedAt ?? current.departedOn ?? "").slice(0, 10),
      completedOn: (job.completedAt ?? current.completedOn ?? "").slice(0, 10),
      introStatus: job.introEmailStatus ?? current.introStatus,
      introSkippedAt: job.introSkippedAt ?? current.introSkippedAt,
      smsSkippedAt: job.smsSkippedAt ?? current.smsSkippedAt,
      bookSkippedAt: job.bookSkippedAt ?? current.bookSkippedAt,
      departSkippedAt: job.departSkippedAt ?? current.departSkippedAt,
      completionEmailed: job.completionEmailed ?? current.completionEmailed,
      keysReturned: job.keysReturned ?? current.keysReturned,
      vacant: job.vacant ?? current.vacant,
    });
    return next;
  }, []);

  useEffect(() => {
    setLogged(null);
    setFeedback("");
    setDetail(null);
    void reload().catch(() => setLoadError("The steps record could not be loaded."));
  }, [reload, row.business, row.jobId]);

  const job = useMemo(() => deskStepJobContext(row, detail), [detail, row]);
  const inferred = useMemo(() => deskInferredFacts(row, detail), [detail, row]);
  const logs = useMemo(() => deskStepLogs(row, detail), [detail, row]);
  const focus = deskDefaultChecklist({
    jobId: row.jobId,
    business: row.business,
    job,
    logs,
    inferred,
    logged,
  });
  const suggestion = suggestNextSteps(focus.stepKey, job);
  const saved = liveStepLogs(logs).find((entry) => entry.id === focus.logId)?.checklist;

  async function afterChange(note: string, change?: DeskStepChange) {
    setFeedback(note);
    onNote?.(note);
    if (change === "undo") setLogged(null);
    await reload().catch(() => undefined);
    onRefresh?.();
  }

  return (
    <section className="desk-section">
      <h3 className="desk-heading">Steps</h3>
      {feedback ? <p className="mt-2 text-sm font-semibold text-slate-900">{feedback}</p> : null}
      {loadError ? <p className="mt-2 text-sm text-slate-700">{loadError}</p> : null}
      <div className="mt-3 grid grid-cols-1 gap-4 min-[900px]:grid-cols-2">
        <StepsBoard
          business={row.business}
          jobId={row.jobId}
          job={job}
          logs={logs}
          inferred={inferred}
          hideChecklist
          onLogged={(entry) => setLogged({ logId: entry.logId, stepKey: entry.stepKey })}
          onChanged={(change) => void afterChange(deskStepChangeNote(change ?? "log"), change)}
        />
        <NextStepChecklist
          key={`${row.jobId}:${focus.logId}:${focus.stepKey}`}
          business={row.business}
          jobId={row.jobId}
          logId={focus.logId}
          suggestion={suggestion}
          currentStatus={job.status}
          initialChecklist={saved}
          newTab
          refreshOnAction
          onApplied={(status) => onStatus?.(row.jobId, status)}
          onDone={() => void afterChange("Checklist updated.")}
        />
      </div>
    </section>
  );
}
