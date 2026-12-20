"use client";

import { useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { pmDraftHref, pmWrongEmailDraft, type MuteKind } from "@/lib/platform/contacts/mute";
import type { Business } from "@/lib/jobs-app/types";
import { wrongEmailLabel, wrongPhoneLabel } from "@/lib/intro-chip";

export function TenantMuteControls({
  business,
  jobId,
  address,
  tenantName,
  phone,
  email,
  phoneMuted,
  emailMuted,
  pmEmail,
  bounced,
  onChanged,
  tone = "jobs",
}: {
  business: Business;
  jobId: string;
  address: string;
  tenantName: string;
  phone: string;
  email: string;
  phoneMuted?: boolean;
  emailMuted?: boolean;
  pmEmail?: string;
  bounced?: boolean;
  onChanged?: () => void;
  tone?: "jobs" | "desk";
}) {
  const desk = tone === "desk";
  const muteClass = desk
    ? "inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900 disabled:text-slate-400"
    : "";
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");

  async function toggle(kind: MuteKind, value: string, muted: boolean) {
    const label = kind === "phone" ? wrongPhoneLabel : wrongEmailLabel;
    const ask = muted
      ? `Mark this ${kind} as ${label}? SMS and emails will skip it. The original value stays on the job.`
      : `Clear ${label} and use this ${kind} again?`;
    if (!window.confirm(ask)) return;
    setBusy(kind);
    setNote("");
    try {
      await postJobs("/jobs/api/job", { action: "muteContact", business, jobId, kind, value, muted });
      onChanged?.();
    } catch {
      setNote("That mute was not saved.");
    } finally {
      setBusy("");
    }
  }

  const draft = pmWrongEmailDraft({ address, tenantName, wrongEmail: email, bounced });
  const href = pmDraftHref(pmEmail ?? "", draft);

  return (
    <div className={desk ? "col-span-2 flex flex-col gap-2" : "mt-2 flex flex-col gap-2"}>
      <div className="flex flex-wrap gap-2">
        {phone.trim() ? (
          <button
            type="button"
            disabled={Boolean(busy)}
            className={desk ? muteClass : `min-h-11 rounded-full border px-3 text-sm font-semibold ${phoneMuted ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-900"}`}
            onClick={() => void toggle("phone", phone, !phoneMuted)}
          >
            {phoneMuted ? `Clear ${wrongPhoneLabel}` : wrongPhoneLabel}
          </button>
        ) : null}
        {email.trim() ? (
          <button
            type="button"
            disabled={Boolean(busy)}
            className={desk ? muteClass : `min-h-11 rounded-full border px-3 text-sm font-semibold ${emailMuted ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-900"}`}
            onClick={() => void toggle("email", email, !emailMuted)}
          >
            {emailMuted ? `Clear ${wrongEmailLabel}` : wrongEmailLabel}
          </button>
        ) : null}
      </div>
      {(emailMuted || bounced) && email.trim() ? (
        href ? (
          <a href={href} className="w-fit text-sm font-semibold text-slate-900 underline">Ask PM for the correct email</a>
        ) : (
          <p className="whitespace-pre-line text-sm text-neutral-700">{draft.body}</p>
        )
      ) : null}
      {note ? <p className="text-sm">{note}</p> : null}
    </div>
  );
}

export function MutedValue({ value, muted, badge }: { value: string; muted?: boolean; badge: string }) {
  if (!value.trim()) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className={muted ? "line-through text-neutral-500" : ""}>{value}</span>
      {muted ? <span className="rounded border border-black px-1 text-xs font-semibold">{badge}</span> : null}
    </span>
  );
}
