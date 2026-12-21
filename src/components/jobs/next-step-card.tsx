"use client";

import { ActionHint, StepHint } from "@/components/jobs/action-hint";
import { MessageSentButton } from "@/components/sms/message-sent-button";
import { JobsLink } from "@/components/jobs/ui";
import type { Business } from "@/lib/jobs-app/types";
import { bouncedStepLabel, skippedStepLabel } from "@/lib/intro-chip";
import { catchUpDoLabel, keptStepLabel } from "@/lib/job-action-hints";
import type { JobNextView } from "@/lib/jobs-app/next-step";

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

export function NextStepCard({ view, jobId = "", business, onSent, onSkip }: { view: JobNextView; jobId?: string; business?: Business; onSent?: () => void; onSkip?: (step: "intro" | "sms" | "book") => void }) {
  if (view.items.length === 0 && !view.action) return null;
  const sms = view.items.find((item) => item.id === "sms" && item.state === "next");

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-black p-4">
      <p className="text-sm">Next step</p>
      {view.stage ? <p className="text-base font-semibold">{view.stage}</p> : null}
      {view.action ? (
        <div className="flex flex-col gap-1">
          <JobsLink href={view.action.href}>{view.action.label}</JobsLink>
          <StepHint stepId={view.action.id} />
        </div>
      ) : <p className="text-base">Nothing further to do here.</p>}
      <ul className="flex flex-col gap-2">
        {view.items.map((item) => {
          const skipped = item.state === "skipped";
          const bounced = item.state === "bounced";
          const when = item.state === "done" ? whenLabel(item.when) : "";
          const on = item.state === "done" || item.state === "next" || bounced;
          const chipClass = `inline-flex min-h-11 items-center rounded-full border px-3 text-sm ${skipped ? "border-neutral-300 bg-neutral-100 text-neutral-500" : on ? "border-black bg-black text-white" : "border-black bg-white text-black"}`;
          const chipText = skipped ? skippedStepLabel(item.id) : bounced ? bouncedStepLabel(item.label) : `${item.state === "done" ? "✓ " : ""}${item.label}${when ? ` · ${when}` : ""}${item.kept ? `  ${keptStepLabel}` : ""}`;
          const departLink = (item.id === "book" || item.id === "depart" || item.id === "keys" || item.id === "neighbour") && item.href;
          return (
            <li key={item.id} className="flex flex-wrap items-center gap-2">
              {departLink ? (
                <a href={item.href} className={chipClass} {...(item.href.startsWith("#") ? {} : { target: "_blank", rel: "noopener noreferrer" })}>{chipText}</a>
              ) : (
                <span className={chipClass}>{chipText}</span>
              )}
              {item.skippable && onSkip && (item.id === "intro" || item.id === "sms" || item.id === "book") ? (
                <span className="flex flex-col">
                  <button type="button" className="min-h-11 px-2 text-sm font-semibold underline" onClick={() => { if (item.id === "intro" || item.id === "sms" || item.id === "book") onSkip(item.id); }}>Skip</button>
                  <ActionHint id={item.id === "intro" ? "skipIntro" : item.id === "sms" ? "skipSms" : "skipBook"} />
                </span>
              ) : null}
              {item.redo && item.href ? <a href={item.href} target="_blank" rel="noopener noreferrer" className="min-h-11 px-2 text-sm font-semibold underline">{catchUpDoLabel}</a> : null}
              {item.id === "keys" || item.id === "neighbour" ? <StepHint stepId={item.id} /> : null}
              {item.id === "sms" && sms && jobId && business ? (
                <MessageSentButton language="en" business={business} jobId={jobId} onSent={onSent} />
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
