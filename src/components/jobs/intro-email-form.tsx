"use client";

import { useEffect, useRef } from "react";
import { BookingPanel } from "@/components/jobs/booking-panel";
import { FieldReason, Marked } from "@/components/jobs/field-error";
import { JobDetailChips } from "@/components/jobs/job-detail-chips";
import { JobsButton } from "@/components/jobs/ui";
import { introBodyToHtml, introTenantLine, type IntroDraftIssue, type IntroTemplate, type IntroTenant } from "@/lib/jobs-app/intro-email";
import { emptyJobDetails, type JobDetails } from "@/lib/jobs-app/job-details";
import type { Business } from "@/lib/jobs-app/types";

const field =
  "min-h-14 w-full rounded-2xl border border-black bg-white px-4 text-lg text-black outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";

export function IntroEmailForm({
  subject,
  body,
  business,
  people,
  picked,
  extra,
  issue,
  busy,
  canCcPm,
  ccPm,
  pmInbox,
  onSubject,
  onBody,
  onPicked,
  onExtra,
  onCc,
  onReset,
  onSend,
  onSkip,
  template,
  details = emptyJobDetails,
  onDetails,
  onTemplate,
  replaceAsk,
  onReplace,
  onKeep,
  jobId = "",
  phone = "",
  tenantName = "",
  jobAddress = "",
  onScheduled,
}: {
  subject: string;
  body: string;
  business: Business;
  people: IntroTenant[];
  picked: boolean[];
  extra: string;
  issue: IntroDraftIssue | null;
  busy: "send" | "skip" | null;
  canCcPm: boolean;
  ccPm: boolean;
  pmInbox: string;
  onSubject: (value: string) => void;
  onBody: (value: string) => void;
  onPicked: (index: number, on: boolean) => void;
  onExtra: (value: string) => void;
  onCc: (on: boolean) => void;
  onReset: () => void;
  onSend: () => void;
  onSkip: () => void;
  template: IntroTemplate;
  details?: JobDetails;
  onDetails?: (details: JobDetails) => void;
  onTemplate: (template: IntroTemplate) => void;
  replaceAsk: boolean;
  onReplace: () => void;
  onKeep: () => void;
  jobId?: string;
  phone?: string;
  tenantName?: string;
  jobAddress?: string;
  onScheduled?: (stamp: string) => void;
}) {
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.max(el.scrollHeight, 192)}px`;
  }, [body]);

  const chip = (on: boolean) =>
    `min-h-11 rounded-full border px-4 text-base font-semibold ${on ? "border-black bg-black text-white" : "border-black bg-white text-black"}`;

  return (
    <>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Email template">
        <button type="button" aria-pressed={template === "default"} className={chip(template === "default")} onClick={() => onTemplate("default")}>
          Default
        </button>
        <button type="button" aria-pressed={template === "booked"} className={chip(template === "booked")} onClick={() => onTemplate("booked")}>
          Already booked
        </button>
      </div>
      {template === "booked" && jobId ? (
        <BookingPanel
          jobId={jobId}
          business={business}
          address={jobAddress}
          tenantName={tenantName}
          phone={phone}
          pmEmail={pmInbox}
          onConfirmed={onScheduled}
        />
      ) : null}
      {replaceAsk ? (
        <div className="rounded-2xl border border-black p-4">
          <p className="text-base">Switching will replace what you&apos;ve written.</p>
          <div className="mt-3 flex gap-2">
            <button type="button" className={chip(true)} onClick={onReplace}>
              Replace
            </button>
            <button type="button" className={chip(false)} onClick={onKeep}>
              Keep my edits
            </button>
          </div>
        </div>
      ) : null}
      <Marked active={issue?.field === "subject"}>
        <label className="flex flex-col gap-2 text-base" htmlFor="intro-subject">
          Subject
          <textarea
            id="intro-subject"
            value={subject}
            rows={2}
            onChange={(event) => onSubject(event.target.value.replace(/[\r\n]+/g, " ").slice(0, 200))}
            className={`${issue?.field === "subject" ? field.replace("border-black", "border-red-600") : field} resize-none py-3 leading-snug`}
          />
        </label>
        <FieldReason message={issue?.field === "subject" ? issue.message : ""} />
      </Marked>
      <Marked active={issue?.field === "recipients" || issue?.field === "extra"}>
        <fieldset className="flex flex-col gap-3">
          <legend className="text-base">Recipients</legend>
          {people.map((row, index) => (
            <label key={`${row.email}-${row.name}-${index}`} className="flex min-h-12 items-center gap-3 text-base">
              <input
                type="checkbox"
                className="h-6 w-6 accent-black"
                checked={picked[index] !== false}
                onChange={(event) => onPicked(index, event.target.checked)}
              />
              {introTenantLine(row)}
            </label>
          ))}
          <label className="flex flex-col gap-2 text-base" htmlFor="intro-extra">
            Extra email
            <input
              id="intro-extra"
              type="email"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              value={extra}
              onChange={(event) => onExtra(event.target.value.slice(0, 120))}
              placeholder="name@email.com"
              className={issue?.field === "extra" ? field.replace("border-black", "border-red-600") : field}
            />
          </label>
        </fieldset>
        <FieldReason message={issue?.field === "recipients" || issue?.field === "extra" ? issue.message : ""} />
      </Marked>
      <JobDetailChips value={details} onChange={(next) => onDetails?.(next)} />
      <Marked active={issue?.field === "body"}>
        <label className="flex flex-col gap-2 text-base" htmlFor="intro-body">
          Email
          <textarea
            id="intro-body"
            ref={bodyRef}
            value={body}
            onChange={(event) => onBody(event.target.value.slice(0, 8000))}
            rows={8}
            className={`${issue?.field === "body" ? field.replace("border-black", "border-red-600") : field} resize-none py-3 leading-relaxed`}
          />
        </label>
        <button type="button" onClick={onReset} className="min-h-11 self-start text-base font-semibold underline">
          Reset to default
        </button>
        <div className="overflow-x-auto rounded-2xl border border-black bg-white p-4" aria-label="Email preview">
          <div dangerouslySetInnerHTML={{ __html: introBodyToHtml(body, business) }} />
        </div>
        <FieldReason message={issue?.field === "body" ? issue.message : ""} />
      </Marked>
      <label className={`flex min-h-14 items-center gap-3 text-base ${canCcPm ? "" : "text-neutral-500"}`}>
        <input
          type="checkbox"
          className="h-6 w-6 accent-black"
          checked={canCcPm && ccPm}
          disabled={!canCcPm || busy !== null}
          onChange={(event) => onCc(event.target.checked)}
        />
        {canCcPm ? `CC property manager (${pmInbox})` : "CC property manager"}
      </label>
      <JobsButton type="button" onClick={onSend} disabled={busy !== null}>
        {busy === "send" ? "Sending" : "Send"}
      </JobsButton>
      <JobsButton type="button" variant="outline" onClick={onSkip} disabled={busy !== null}>
        {busy === "skip" ? "Skipping" : "Skip"}
      </JobsButton>
    </>
  );
}
