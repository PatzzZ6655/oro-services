"use client";

import { useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { ActionHint } from "@/components/jobs/action-hint";
import { catchUpDoLabel } from "@/lib/job-action-hints";
import { JobsButton } from "@/components/jobs/ui";
import { openWebPage } from "@/lib/jobs-app/web-page-link";
import { statusPickerLists } from "@/lib/job-status/common-status";
import type { BusinessId } from "@/lib/job-status/map";
import type { CatchStepId } from "@/lib/jobs-app/status-catch-up";
import { statusDisplayLabel } from "@/lib/jobs-app/status-display";

type Step = { id: CatchStepId; label: string; href: string };
type Choice = "skip" | "do";

export function StatusCatchUp({
  business,
  jobId,
  from,
  quoteState = "",
  preset,
  onSaved,
}: {
  business: BusinessId;
  jobId: string;
  from: string;
  quoteState?: string;
  /** Set when Confirm next status already chose the target. */
  preset?: string;
  onSaved: (status: string) => void;
}) {
  const lists = statusPickerLists(business);
  const [sub, setSub] = useState("");
  const [target, setTarget] = useState(preset ?? "");
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function review(to: string) {
    if (!to || to === from) return;
    setBusy(true);
    setError("");
    try {
      const preview = await postJobs<{ direct?: boolean; steps?: Step[] }>("/jobs/api/job", { action: "statusCatchUp", business, jobId, status: to, quoteState });
      if (preview.direct || !preview.steps?.length) {
        await apply(to, []);
        return;
      }
      setTarget(to);
      setSteps(preview.steps);
      setChoices(Object.fromEntries(preview.steps.map((step) => [step.id, "skip"])));
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The status could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  async function apply(to: string, rows: { id: CatchStepId; choice: Choice }[]) {
    const saved = await postJobs<{ href?: string; status?: string }>("/jobs/api/job", { action: "statusApply", business, jobId, status: to, quoteState, choices: rows });
    if (saved.href) {
      openWebPage(saved.href);
      return;
    }
    setSteps(null);
    setTarget("");
    onSaved(saved.status?.trim() || to);
  }

  async function confirm() {
    if (!steps) return;
    setBusy(true);
    setError("");
    try {
      await apply(target, steps.map((step) => ({ id: step.id, choice: choices[step.id] ?? "skip" })));
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The status could not be saved.");
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {preset ? (
        <JobsButton type="button" disabled={busy} onClick={() => void review(preset)}>Confirm {statusDisplayLabel(preset)}</JobsButton>
      ) : (
        <div className="grid gap-3 min-[700px]:grid-cols-2">
          <label className="flex flex-col gap-1 text-base">
            Status
            <select value={lists.common.includes(sub) ? sub : ""} onChange={(event) => { setSub(event.target.value); setSteps(null); setError(""); }} className="min-h-11 rounded-xl border border-black px-3">
              <option value="">Choose</option>
              {lists.common.map((label) => <option key={label} value={label}>{statusDisplayLabel(label)}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-base">
            More
            <select value={lists.more.includes(sub) ? sub : ""} onChange={(event) => { setSub(event.target.value); setSteps(null); setError(""); }} className="min-h-11 rounded-xl border border-black px-3">
              <option value="">More</option>
              {lists.more.map((label) => <option key={label} value={label}>{statusDisplayLabel(label)}</option>)}
            </select>
          </label>
          <div className="min-[700px]:col-span-2">
            <JobsButton type="button" variant="outline" disabled={busy || !sub || sub === from} onClick={() => void review(sub)}>Save status</JobsButton>
            <ActionHint id="statusSave" />
          </div>
        </div>
      )}
      {steps && steps.length > 0 ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-black p-3">
          <p className="text-base">These steps have no record. Skip is the default.</p>
          {steps.map((step) => (
            <fieldset key={step.id} className="flex flex-col gap-2">
              <legend className="text-base font-semibold">{step.label}</legend>
              <label className="flex min-h-11 items-center gap-2 text-base">
                <input type="radio" name={step.id} checked={(choices[step.id] ?? "skip") === "skip"} onChange={() => setChoices((current) => ({ ...current, [step.id]: "skip" }))} />
                Skip
              </label>
              <label className="flex min-h-11 items-center gap-2 text-base">
                <input type="radio" name={step.id} checked={choices[step.id] === "do"} onChange={() => setChoices((current) => ({ ...current, [step.id]: "do" }))} />
                {catchUpDoLabel}
              </label>
            </fieldset>
          ))}
          <JobsButton type="button" disabled={busy} onClick={() => void confirm()}>Save status</JobsButton>
          <ActionHint id="catchUpSave" />
          <button type="button" className="min-h-11 text-base font-semibold underline" disabled={busy} onClick={() => { setSteps(null); setTarget(""); }}>Back</button>
        </div>
      ) : null}
      {error ? <p className="text-base">{error}</p> : null}
    </div>
  );
}
