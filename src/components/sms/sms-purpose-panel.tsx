"use client";

import { useEffect, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { NextStepChecklist } from "@/components/jobs/next-step-checklist";
import { suggestNextSteps } from "@/lib/jobs-app/step-library";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import {
  clearSmsPurposePending,
  readSmsPurposePending,
  smsPurposeAfterOpen,
  smsPurposeConfirmLabel,
  smsPurposeLinked,
  smsPurposeNone,
  smsPurposeOptions,
  smsPurposeSuccessLabel,
  writeSmsPurposePending,
  type SmsPurposeId,
} from "@/lib/sms-purpose";

function browserStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function useSmsPurposeFlow(jobId: string, business: string) {
  const linked = smsPurposeLinked(jobId, business);
  const company = isBusiness(business) ? business : null;
  const [purpose, setPurpose] = useState<SmsPurposeId>(smsPurposeNone);
  const [pending, setPending] = useState<SmsPurposeId | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [logged, setLogged] = useState<{ logId: string; stepKey: string } | null>(null);

  useEffect(() => {
    if (!linked) return;
    const stored = readSmsPurposePending(browserStore(), jobId);
    if (!stored) return;
    setPending(stored.purpose);
    setPurpose(stored.purpose);
    setConfirming(true);
  }, [jobId, linked]);

  useEffect(() => {
    if (!linked) return;
    let left = false;
    const reveal = () => {
      const stored = readSmsPurposePending(browserStore(), jobId);
      if (!stored) return;
      setPending(stored.purpose);
      setPurpose(stored.purpose);
      setConfirming(true);
    };
    const onVisible = () => {
      if (document.visibilityState === "hidden") {
        left = true;
        return;
      }
      if (left || readSmsPurposePending(browserStore(), jobId)) reveal();
    };
    const onShow = () => reveal();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [jobId, linked]);

  function markOpened() {
    if (!linked || !company) return;
    writeSmsPurposePending(browserStore(), {
      jobId,
      business: company,
      purpose: smsPurposeAfterOpen(purpose) === "pending" ? purpose : "contacting-1",
      openedAt: new Date().toISOString(),
    });
    setPending(purpose);
    setNote("");
    setError("");
    window.setTimeout(() => {
      if (document.visibilityState === "visible" && readSmsPurposePending(browserStore(), jobId)) setConfirming(true);
    }, 700);
  }

  async function confirm() {
    if (!linked || !company || !pending || busy) return;
    setBusy(true);
    setError("");
    setNote("");
    try {
      const stepKey = pending === "quoting" ? "quoting_contact_1" : pending === "in-progress" ? "in_progress_contact" : pending === "return-visit" ? "revisit" : pending === "after-sales" ? "after_sales_feedback" : pending === "contacting-2" ? "contacting_2" : pending === "contacting-3" ? "contacting_3" : "first_contact_sms";
      const result = await postJobs<{ log?: { id: string }; message?: string }>("/jobs/api/job", {
        action: "appendStepLog",
        business: company,
        jobId,
        stepKey,
        outcome: "sent",
        source: "sms",
      });
      clearSmsPurposePending(browserStore(), jobId);
      setConfirming(false);
      setPending(null);
      setPurpose(smsPurposeNone);
      setLogged({ logId: result.log?.id ?? "", stepKey });
      setNote(result.log ? "SMS logged. Confirm the next step below, or Skip." : (result.message || smsPurposeSuccessLabel(pending, "")));
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The job was not updated.");
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    clearSmsPurposePending(browserStore(), jobId);
    setConfirming(false);
    setPending(null);
    setPurpose(smsPurposeNone);
    setBusy(false);
    setError("");
    setNote("Job status was left unchanged.");
  }

  return { linked, purpose, setPurpose, pending, confirming, busy, note, error, markOpened, confirm, cancel, logged, company };
}

export function SmsPurposeFields({
  purpose,
  onChange,
}: {
  purpose: SmsPurposeId;
  onChange: (purpose: SmsPurposeId) => void;
}) {
  return (
    <label className="flex flex-col gap-2 text-base">
      <span className="font-semibold text-black">SMS purpose / update job status</span>
      <span className="text-sm text-slate-600">短信目的 / 更新工单状态</span>
      <select
        value={purpose}
        onChange={(event) => onChange(event.target.value as SmsPurposeId)}
        className="min-h-12 w-full rounded-2xl border border-black bg-white px-3 text-base text-black"
      >
        {smsPurposeOptions.map((option) => (
          <option key={option.id} value={option.id}>
            {option.id === smsPurposeNone ? `${option.label} / ${option.labelZh}` : option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function SmsPurposeConfirm({
  purpose,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  purpose: SmsPurposeId;
  busy: boolean;
  error: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-black bg-white px-4 py-4">
      <p className="text-base font-semibold text-black">Log this SMS?</p>
      <p className="text-sm text-slate-600">Pick the outcome. Job status stays until you confirm it on the next-step checklist.</p>
      <button
        type="button"
        disabled={busy}
        onClick={onConfirm}
        className="flex min-h-14 items-center justify-center rounded-2xl bg-black px-4 text-center text-lg font-semibold text-white disabled:opacity-40"
      >
        {busy ? "Updating…" : `${smsPurposeConfirmLabel(purpose, "zh")} / ${smsPurposeConfirmLabel(purpose, "en")}`}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={onCancel}
        className="flex min-h-14 items-center justify-center rounded-2xl border border-black bg-white px-4 text-center text-lg font-semibold text-black disabled:opacity-40"
      >
        Skip
      </button>
      {error ? <p className="rounded-2xl border border-black bg-white px-3 py-2 text-base text-black">{error}</p> : null}
    </section>
  );
}

export function SmsPurposeNote({ note }: { note: string }) {
  if (!note) return null;
  return <p className="text-base font-semibold text-black">{note}</p>;
}

export function SmsPurposeChecklist({
  business,
  jobId,
  logId,
  stepKey,
  status = "",
}: {
  business: Business;
  jobId: string;
  logId: string;
  stepKey: string;
  status?: string;
}) {
  if (!logId) return null;
  return <NextStepChecklist business={business} jobId={jobId} logId={logId} suggestion={suggestNextSteps(stepKey, { jobId, business, status })} currentStatus={status} />;
}
