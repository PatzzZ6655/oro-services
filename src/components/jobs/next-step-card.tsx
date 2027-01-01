"use client";

import { ActionHint, StepHint } from "@/components/jobs/action-hint";
import { flowCard, flowLabel, flowPillAction, flowPillDone, flowPillLater, flowPillNext, flowPillSkip } from "@/components/jobs/flow-style";
import { MessageSentButton } from "@/components/sms/message-sent-button";
import { JobsLink } from "@/components/jobs/ui";
import type { Business } from "@/lib/jobs-app/types";
import { bouncedStepLabel, skippedStepLabel } from "@/lib/intro-chip";
import { catchUpDoLabel, keptStepLabel } from "@/lib/job-action-hints";
import type { JobChecklistItem, JobNextView } from "@/lib/jobs-app/next-step";

function whenLabel(value: string): string {
  const date = new Date(value);
  if (!value.trim() || !Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function chipClass(item: JobChecklistItem): string {
  if (item.state === "skipped") return flowPillSkip;
  if (item.state === "done" || item.state === "bounced") return flowPillDone;
  if (item.state === "next") return flowPillNext;
  return flowPillLater;
}

export function NextStepCard({
  view,
  jobId = "",
  business,
  onSent,
  onSkip,
  schedule = false,
  actionBusy = false,
  compact = false,
}: {
  view: JobNextView;
  jobId?: string;
  business?: Business;
  onSent?: () => void;
  onSkip?: (step: "intro" | "sms" | "book") => void;
  schedule?: boolean;
  actionBusy?: boolean;
  compact?: boolean;
}) {
  if (view.items.length === 0 && !view.action) return null;
  const sms = view.items.find((item) => item.id === "sms");
  const smsNext = sms?.state === "next";
  const showAction = Boolean(view.action) && !(schedule && (view.action?.id === "sms" || view.action?.id === "book"));
  const waiting = view.items.some((item) => item.state === "next" || item.state === "later");

  const renderItem = (item: JobChecklistItem) => {
    const skipped = item.state === "skipped";
    const bounced = item.state === "bounced";
    const when = item.state === "done" ? whenLabel(item.when) : "";
    const chipText = skipped ? skippedStepLabel(item.id) : bounced ? bouncedStepLabel(item.label) : `${item.state === "done" ? "✓ " : ""}${item.label}${when ? ` · ${when}` : ""}${item.kept ? `  ${keptStepLabel}` : ""}`;
    const bookOnSchedule = schedule && (item.id === "book" || item.id === "keys" || item.id === "neighbour");
    const departLink = !bookOnSchedule && (item.id === "book" || item.id === "depart" || item.id === "keys" || item.id === "neighbour") && item.href;
    const smsAction = item.id === "sms" && item.href;
    const representedByPrimary = compact && showAction && item.state === "next" && item.id === view.action?.id && item.href === view.action.href;
    const canSkip = Boolean(item.skippable && onSkip && (item.id === "intro" || item.id === "sms" || item.id === "book"));
    const canConfirmSms = item.id === "sms" && smsNext && jobId && business;
    if (representedByPrimary && !canSkip && !canConfirmSms && !item.redo && !schedule) return null;
    return (
      <li key={item.id} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {representedByPrimary ? null : departLink ? (
            <a href={item.href} className={chipClass(item)} {...(item.href.startsWith("#") ? {} : { target: "_blank", rel: "noopener noreferrer" })}>{chipText}</a>
          ) : (
            <span className={chipClass(item)}>{chipText}</span>
          )}
          {schedule && smsAction && (item.state === "next" || item.state === "done" || item.state === "skipped") ? (
            <a href={item.href} className={item.state === "next" ? flowPillNext : flowPillAction}>
              {item.state === "next" ? (item.button || item.label) : "Text again"}
            </a>
          ) : null}
          {item.skippable && onSkip && (item.id === "intro" || item.id === "sms" || item.id === "book") ? (
            <button type="button" aria-label={`Skip ${item.label}`} className={`${flowPillAction} disabled:opacity-40`} disabled={actionBusy} onClick={() => { if (item.id === "intro" || item.id === "sms" || item.id === "book") onSkip(item.id); }}>Skip</button>
          ) : null}
          {item.redo && item.href ? <a href={item.href} target="_blank" rel="noopener noreferrer" className={flowPillAction}>{catchUpDoLabel}</a> : null}
          {item.id === "sms" && smsNext && jobId && business ? (
            <MessageSentButton language="en" business={business} jobId={jobId} onSent={onSent} />
          ) : null}
        </div>
        {item.skippable && onSkip && item.id === "sms" ? <ActionHint id="skipSms" /> : null}
        {item.skippable && onSkip && item.id === "intro" ? <ActionHint id="skipIntro" /> : null}
        {item.skippable && onSkip && item.id === "book" ? <ActionHint id="skipBook" /> : null}
        {schedule && item.id === "sms" && smsAction && item.state === "next" ? <ActionHint id="openSms" /> : null}
        {item.id === "keys" || item.id === "neighbour" ? <StepHint stepId={item.id} /> : null}
      </li>
    );
  };
  const focusItem = compact && showAction ? view.items.find((item) => item.id === view.action?.id) : undefined;
  const otherItems = focusItem ? view.items.filter((item) => item !== focusItem) : [];
  const focusedControls = focusItem ? renderItem(focusItem) : null;

  return (
    <section className={compact ? "flex min-w-0 flex-col gap-3 rounded-xl border border-neutral-200 bg-white p-4" : flowCard}>
      <p className={flowLabel}>{schedule ? "Steps" : "Next step"}</p>
      {!schedule && !compact && view.stage ? <p className="text-base font-semibold">{view.stage}</p> : null}
      {view.notice ? <p role="status" className="text-sm text-neutral-700">{view.notice}</p> : null}
      {showAction && view.action ? (
        <div className="flex flex-col gap-1">
          <JobsLink href={view.action.href}>{view.action.label}</JobsLink>
          <StepHint stepId={view.action.id} />
        </div>
      ) : !waiting && !view.notice ? <p className="text-base">Nothing further to do here.</p> : null}
      {focusItem ? (
        <>
          {focusedControls ? <ul className="flex flex-col gap-2">{focusedControls}</ul> : null}
          {otherItems.length ? (
            <details className="border-t border-neutral-200 pt-1">
              <summary className="min-h-11 cursor-pointer text-sm font-semibold leading-[2.75rem]">Other steps ({otherItems.length})</summary>
              <ul className="flex flex-col gap-3 pb-1">{otherItems.map(renderItem)}</ul>
            </details>
          ) : null}
        </>
      ) : <ul className="flex flex-col gap-3">{view.items.map(renderItem)}</ul>}

    </section>
  );
}
