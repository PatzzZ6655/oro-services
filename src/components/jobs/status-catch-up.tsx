"use client";

import { useRef, useState } from "react";
import { withExclusiveAction } from "@/lib/jobs-app/action-gate";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { ActionHint } from "@/components/jobs/action-hint";
import { backwardAsk, backwardKeepLabel, backwardRedoLabel, catchUpDoLabel, redoEditLabel, redoSendLabel, redoSentNote, redoSkipLabel, redoSkippedNote } from "@/lib/job-action-hints";
import { JobsButton } from "@/components/jobs/ui";
import { openWebPage } from "@/lib/jobs-app/web-page-link";
import { statusPickerLists } from "@/lib/job-status/common-status";
import type { BusinessId } from "@/lib/job-status/map";
import type { CatchStepId } from "@/lib/jobs-app/status-catch-up";
import { statusDisplayLabel } from "@/lib/jobs-app/status-display";

type Step = { id: CatchStepId; label: string; href: string };
type Choice = "skip" | "do";
type RedoMessage = { id: string; label: string; channel: "email" | "sms"; subject: string; body: string };

export function StatusCatchUp({
  business,
  jobId,
  from,
  quoteState = "",
  preset,
  onSaved,
  tone = "jobs",
}: {
  business: BusinessId;
  jobId: string;
  from: string;
  quoteState?: string;
  /** Set when Confirm next status already chose the target. */
  preset?: string;
  onSaved: (status: string) => void;
  tone?: "jobs" | "desk";
}) {
  const desk = tone === "desk";
  const labelClass = desk ? "text-xs font-medium text-slate-500" : "text-base";
  const fieldClass = desk ? "min-h-11 max-w-xs rounded-xl border border-slate-200 px-3 text-sm text-slate-900" : "min-h-11 rounded-xl border border-black px-3";
  const actionClass = desk ? "inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900 disabled:text-slate-400" : "";
  const lists = statusPickerLists(business);
  const [sub, setSub] = useState("");
  const [target, setTarget] = useState(preset ?? "");
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState(false);
  const actionLock = useRef(false);
  const completedMessageIds = useRef(new Set<string>());
  const [completedMessages, setCompletedMessages] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");
  const [saveNote, setSaveNote] = useState("");
  const [backwardTo, setBackwardTo] = useState("");
  const [messages, setMessages] = useState<RedoMessage[]>([]);
  const [editing, setEditing] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [messageNote, setMessageNote] = useState<Record<string, string>>({});
  const [skippedMessages, setSkippedMessages] = useState<Record<string, boolean>>({});

  async function perform(action: () => Promise<void>) {
    await withExclusiveAction(actionLock, async () => {
      setBusy(true);
      setError("");
      setSaveNote("");
      try {
        await action();
      } catch (reason) {
        setError(reason instanceof JobsClientError ? reason.message : "The status could not be saved.");
      } finally {
        setBusy(false);
      }
    });
  }

  async function review(to: string) {
    if (!to || to === from) return;
    await perform(async () => {
      const preview = await postJobs<{ direct?: boolean; backward?: boolean; steps?: Step[] }>("/jobs/api/job", { action: "statusCatchUp", business, jobId, status: to, quoteState });
      if (preview.backward) {
        setBackwardTo(to);
        setSteps(null);
        return;
      }
      if (preview.direct || !preview.steps?.length) {
        await apply(to, []);
        return;
      }
      setTarget(to);
      setSteps(preview.steps);
      setChoices(Object.fromEntries(preview.steps.map((step) => [step.id, "skip"])));
    });
  }

  async function apply(to: string, rows: { id: CatchStepId; choice: Choice }[], backward?: "redo" | "keep") {
    const saved = await postJobs<{ href?: string; status?: string; messages?: RedoMessage[] }>("/jobs/api/job", { action: "statusApply", business, jobId, status: to, quoteState, choices: rows, backward });
    setSteps(null);
    setTarget("");
    setBackwardTo("");
    setMessages(saved.messages ?? []);
    completedMessageIds.current.clear();
    setCompletedMessages({});
    setSkippedMessages({});
    setMessageNote({});
    setEditing("");
    setDrafts(Object.fromEntries((saved.messages ?? []).map((message) => [message.id, message.body])));
    onSaved(saved.status?.trim() || to);
    setSaveNote("Status saved.");
    if (saved.href) openWebPage(saved.href);
  }

  async function sendRedo(message: RedoMessage) {
    if (completedMessageIds.current.has(message.id) || skippedMessages[message.id]) return;
    const body = (drafts[message.id] ?? message.body).trim();
    if (!body) return;
    await perform(async () => {
      try {
        const sent = await postJobs<{ message?: string; href?: string; manual?: boolean }>("/jobs/api/job", {
          action: "statusRedoSend",
          confirm: true,
          business,
          jobId,
          step: message.id,
          subject: message.subject,
          body,
        });
        if (sent.href) openWebPage(sent.href);
        // A manual SMS opens Messages only; an acknowledged email must not be sent again.
        if (!sent.manual) {
          completedMessageIds.current.add(message.id);
          setCompletedMessages((current) => ({ ...current, [message.id]: true }));
        }
        setMessageNote((current) => ({ ...current, [message.id]: sent.message || redoSentNote }));
        setEditing("");
      } catch (reason) {
        const definitelyUnsent = reason instanceof JobsClientError && reason.status >= 400 && reason.status < 500 && /nothing was sent/i.test(reason.message);
        const ambiguous = message.channel === "email" && !definitelyUnsent;
        if (ambiguous) {
          completedMessageIds.current.add(message.id);
          setCompletedMessages((current) => ({ ...current, [message.id]: true }));
          setMessageNote((current) => ({ ...current, [message.id]: "Send outcome uncertain. Check Sent mail before retrying." }));
          return;
        }
        throw reason;
      }
    });
  }

  async function confirm() {
    if (!steps) return;
    await perform(() => apply(target, steps.map((step) => ({ id: step.id, choice: choices[step.id] ?? "skip" }))));
  }

  return (
    <div className="flex flex-col gap-3" aria-busy={busy}>
      {busy ? <p role="status" className={desk ? "text-sm text-slate-600" : "text-base"}>Working…</p> : null}
      {preset ? (
        desk ? <button type="button" className={actionClass} disabled={busy} onClick={() => void review(preset)}>Confirm {statusDisplayLabel(preset)}</button> : <JobsButton type="button" disabled={busy} onClick={() => void review(preset)}>Confirm {statusDisplayLabel(preset)}</JobsButton>
      ) : (
        <div className={desk ? "grid gap-2 min-[700px]:grid-cols-2" : "grid gap-3 min-[700px]:grid-cols-2"}>
          <label className={`flex flex-col gap-1 ${labelClass}`}>
            {desk ? null : "Status"}
            <select aria-label="Status" disabled={busy} value={lists.common.includes(sub) ? sub : ""} onChange={(event) => { setSub(event.target.value); setSteps(null); setBackwardTo(""); setError(""); setSaveNote(""); }} className={fieldClass}>
              <option value="">Choose</option>
              {lists.common.map((label) => <option key={label} value={label}>{statusDisplayLabel(label)}</option>)}
            </select>
          </label>
          <label className={`flex flex-col gap-1 ${labelClass}`}>
            {desk ? null : "More"}
            <select aria-label="More" disabled={busy} value={lists.more.includes(sub) ? sub : ""} onChange={(event) => { setSub(event.target.value); setSteps(null); setBackwardTo(""); setError(""); setSaveNote(""); }} className={fieldClass}>
              <option value="">More</option>
              {lists.more.map((label) => <option key={label} value={label}>{statusDisplayLabel(label)}</option>)}
            </select>
          </label>
          <div className="min-[700px]:col-span-2">
            {desk ? <button type="button" className={actionClass} disabled={busy || !sub || sub === from} onClick={() => void review(sub)}>Save status</button> : <JobsButton type="button" variant="outline" disabled={busy || !sub || sub === from} onClick={() => void review(sub)}>Save status</JobsButton>}
            <ActionHint id="statusSave" />
          </div>
        </div>
      )}
      {backwardTo ? (
        <div className="flex flex-col gap-2">
          <p className={desk ? "text-sm text-slate-900" : "text-base"}>{backwardAsk}</p>
          {desk ? <button type="button" className={actionClass} disabled={busy} onClick={() => void perform(() => apply(backwardTo, [], "redo"))}>{backwardRedoLabel}</button> : <JobsButton type="button" disabled={busy} onClick={() => void perform(() => apply(backwardTo, [], "redo"))}>{backwardRedoLabel}</JobsButton>}
          {desk ? <button type="button" className={actionClass} disabled={busy} onClick={() => void perform(() => apply(backwardTo, [], "keep"))}>{backwardKeepLabel}</button> : <JobsButton type="button" variant="outline" disabled={busy} onClick={() => void perform(() => apply(backwardTo, [], "keep"))}>{backwardKeepLabel}</JobsButton>}
          <button type="button" className={desk ? actionClass : "min-h-11 text-base font-semibold underline"} disabled={busy} onClick={() => setBackwardTo("")}>Cancel</button>
        </div>
      ) : null}
      {messages.length > 0 ? (
        <div className="flex flex-col gap-3">
          {messages.map((message) => (
            <div key={message.id} className="flex flex-col gap-2">
              <p className={desk ? "text-xs font-medium text-slate-500" : "text-base font-semibold"}>{message.label}</p>
              {message.subject ? <p className={desk ? "text-sm text-slate-900" : "text-base"}>{message.subject}</p> : null}
              {editing === message.id ? (
                <textarea disabled={busy} value={drafts[message.id] ?? message.body} onChange={(event) => setDrafts((current) => ({ ...current, [message.id]: event.target.value }))} rows={6} className={desk ? "rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" : "rounded-xl border border-black px-3 py-2 text-base"} />
              ) : (
                <p className={`whitespace-pre-wrap ${desk ? "text-sm text-slate-900" : "text-base"}`}>{drafts[message.id] ?? message.body}</p>
              )}
              {skippedMessages[message.id] || completedMessages[message.id] ? null : <button type="button" className={desk ? actionClass : "min-h-11 text-base font-semibold underline"} disabled={busy} onClick={() => { setSkippedMessages((current) => ({ ...current, [message.id]: true })); setMessageNote((current) => ({ ...current, [message.id]: redoSkippedNote })); }}>{redoSkipLabel}</button>}
              {skippedMessages[message.id] || completedMessages[message.id] ? null : <button type="button" className={desk ? actionClass : "min-h-11 text-base font-semibold underline"} disabled={busy} onClick={() => setEditing(message.id)}>{redoEditLabel}</button>}
              {skippedMessages[message.id] || completedMessages[message.id] ? null : <button type="button" className={desk ? actionClass : "min-h-11 text-base font-semibold underline"} disabled={busy} onClick={() => void sendRedo(message)}>{redoSendLabel}</button>}
              {messageNote[message.id] ? <p role="status" className={desk ? "text-sm text-slate-900" : "text-base"}>{messageNote[message.id]}</p> : null}
            </div>
          ))}
        </div>
      ) : null}
      {steps && steps.length > 0 ? (
        <div className={desk ? "flex flex-col gap-3" : "flex flex-col gap-3 rounded-2xl border border-black p-3"}>
          <p className={desk ? "text-sm text-slate-900" : "text-base"}>These steps have no record. Skip is the default.</p>
          {steps.map((step) => (
            <fieldset key={step.id} disabled={busy} className="flex flex-col gap-2">
              <legend className={desk ? "text-xs font-medium text-slate-500" : "text-base font-semibold"}>{step.label}</legend>
              <label className={`flex min-h-11 items-center gap-2 ${desk ? "text-sm text-slate-900" : "text-base"}`}>
                <input type="radio" name={step.id} checked={(choices[step.id] ?? "skip") === "skip"} onChange={() => setChoices((current) => ({ ...current, [step.id]: "skip" }))} />
                Skip
              </label>
              <label className={`flex min-h-11 items-center gap-2 ${desk ? "text-sm text-slate-900" : "text-base"}`}>
                <input type="radio" name={step.id} checked={choices[step.id] === "do"} onChange={() => setChoices((current) => ({ ...current, [step.id]: "do" }))} />
                {catchUpDoLabel}
              </label>
            </fieldset>
          ))}
          {desk ? <button type="button" className={actionClass} disabled={busy} onClick={() => void confirm()}>Save status</button> : <JobsButton type="button" disabled={busy} onClick={() => void confirm()}>Save status</JobsButton>}
          <ActionHint id="catchUpSave" />
          <button type="button" className={desk ? actionClass : "min-h-11 text-base font-semibold underline"} disabled={busy} onClick={() => { setSteps(null); setTarget(""); }}>Back</button>
        </div>
      ) : null}
      {saveNote ? <p role="status" className={desk ? "text-sm text-slate-900" : "text-base"}>{saveNote}</p> : null}
      {error ? <p role="alert" className={desk ? "text-sm text-slate-900" : "text-base"}>{error}</p> : null}
    </div>
  );
}
