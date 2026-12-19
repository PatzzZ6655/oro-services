"use client";

import { useEffect, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { SmsPicker } from "@/components/jobs/sms-picker";
import { JobsButton } from "@/components/jobs/ui";
import type { CompletionPlan } from "@/lib/jobs-app/contact-situation";
import type { Business } from "@/lib/jobs-app/types";

export function LeaveCompletion({
  business,
  jobId,
  address,
  jobTitle,
  initial,
}: {
  business: Business;
  jobId: string;
  address: string;
  jobTitle: string;
  initial?: CompletionPlan | null;
}) {
  const [includeVoucher, setIncludeVoucher] = useState(false);
  const [includeReview, setIncludeReview] = useState(false);
  const [plan, setPlan] = useState<CompletionPlan | null>(initial ?? null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [smsReady, setSmsReady] = useState(false);

  useEffect(() => {
    let cancel = false;
    void postJobs<{ plan?: CompletionPlan }>("/jobs/api/leave/complete", {
      action: "plan",
      business,
      jobId,
      includeVoucher,
      includeReview,
    }).then((body) => {
      if (!cancel && body.plan) setPlan(body.plan);
    }).catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, [business, jobId, includeVoucher, includeReview]);

  async function send() {
    if (!confirm) {
      setConfirm(true);
      return;
    }
    setBusy(true);
    setNote("");
    try {
      const sent = await postJobs<{ channel?: string; message?: string; sms?: string; phone?: string }>("/jobs/api/leave/complete", {
        action: "send",
        business,
        jobId,
        includeVoucher,
        includeReview,
        confirm: true,
      });
      setNote(sent.message || "Done.");
      if (sent.channel === "sms") setSmsReady(true);
      setConfirm(false);
    } catch (reason) {
      setNote(reason instanceof JobsClientError ? reason.message : "The completion message was not sent.");
    } finally {
      setBusy(false);
    }
  }

  if (!plan) return null;
  const preview = plan.channel === "email" ? plan.email : plan.sms;

  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-black px-4 py-4">
      <h2 className="text-lg font-semibold">Completion message</h2>
      <p className="text-sm">{plan.label} · {plan.channel === "email" ? "Email on the job thread" : "SMS"}</p>
      <label className="flex min-h-14 items-center gap-3 text-base">
        <input type="checkbox" className="h-6 w-6 accent-black" checked={includeVoucher} onChange={(event) => setIncludeVoucher(event.target.checked)} />
        Include $60 voucher
      </label>
      <label className="flex min-h-14 items-center gap-3 text-base">
        <input type="checkbox" className="h-6 w-6 accent-black" checked={includeReview} onChange={(event) => setIncludeReview(event.target.checked)} />
        Include review link
      </label>
      <p className="whitespace-pre-wrap text-base">{preview}</p>
      {plan.neighbour ? <p className="text-sm">Neighbour involved: {plan.neighbour.name || "Neighbour"}</p> : null}
      {smsReady && plan.channel === "sms" ? (
        <SmsPicker
          jobId={jobId}
          contacts={plan.target.phone ? [{ name: plan.target.name, phone: plan.target.phone, sms: plan.sms }] : []}
          topSms={plan.sms}
          address={address}
          jobTitle={jobTitle}
          allowManual={!plan.target.phone}
          verbatim
        />
      ) : (
        <>
          <JobsButton type="button" disabled={busy} onClick={() => void send()}>
            {confirm ? "Confirm send" : plan.channel === "email" ? "Send completion email" : "Prepare completion SMS"}
          </JobsButton>
          {confirm ? <p className="text-sm">This sends only after you confirm. Nothing goes out on its own.</p> : null}
        </>
      )}
      {note ? <p className="text-base">{note}</p> : null}
    </section>
  );
}
