"use client";

import { useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { EmailHtmlPreview } from "@/components/jobs/email-preview";
import { JobsButton, Screen, fieldClass } from "@/components/jobs/ui";
import { reminderCompanyCopy, reminderEmail } from "@/lib/platform/billing/invoice-reminder";
import type { QuoteCompany } from "@/lib/platform/billing/quote-mail";

export function InvoiceReminderReview({
  business,
  jobId,
  title,
  address,
  invoiceNumber,
  pdfUrl,
  testJob,
  pmEmail = "",
  onBack,
  onSent,
}: {
  business: QuoteCompany;
  jobId: string;
  title: string;
  address: string;
  invoiceNumber: string;
  pdfUrl: string;
  testJob: boolean;
  pmEmail?: string;
  onBack: () => void;
  onSent: () => void;
}) {
  const mail = reminderEmail({ business, number: invoiceNumber, address });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");

  async function send() {
    if (!confirm || sent || busy) return;
    setBusy("Sending");
    setError("");
    try {
      const result = await postJobs<{ message: string }>("/jobs/api/invoice", {
        mode: "invoiceReminderSend",
        business,
        jobId,
        title,
        address,
        number: invoiceNumber,
        confirm: true,
      });
      setSent(result.message);
      onSent();
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The reminder was not sent.");
      setConfirm(false);
    } finally {
      setBusy("");
    }
  }

  return (
    <Screen title="Payment reminder" back={<button type="button" className="min-h-11 text-base font-semibold underline" onClick={onBack}>Back</button>}>
      <div className="flex flex-col gap-4">
        <p className="text-base">To: {testJob ? mail.to : pmEmail || "No property manager email"}</p>
        {!testJob && pmEmail ? <p className="text-base">CC: {reminderCompanyCopy(business)}</p> : null}
        <p className="text-base">Subject: {mail.subject}</p>
        {pdfUrl ? <a href={pdfUrl} className="inline-flex min-h-11 w-fit items-center text-base font-semibold underline" target="_blank" rel="noopener noreferrer">Invoice PDF</a> : <p className="text-base">No PDF link on this invoice.</p>}
        <textarea readOnly value={mail.text} rows={14} className={`${fieldClass} py-3`} />
        <EmailHtmlPreview text={mail.text} company={business} />
        {error ? <p className="text-base">{error}</p> : null}
        {sent ? <p className="text-base">{sent}</p> : null}
        {!testJob && !pmEmail ? <p className="text-base">This job has no property manager email. Send is off.</p> : null}
        {(testJob || pmEmail) && !sent && !confirm ? <JobsButton type="button" disabled={busy !== ""} onClick={() => setConfirm(true)}>Send</JobsButton> : null}
        {(testJob || pmEmail) && !sent && confirm ? (
          <>
            <p className="text-base">Send this reminder once to {testJob ? mail.to : pmEmail}?</p>
            <JobsButton type="button" disabled={busy !== ""} onClick={() => void send()}>Send this reminder</JobsButton>
            <JobsButton type="button" variant="outline" onClick={() => setConfirm(false)}>Back</JobsButton>
          </>
        ) : null}
      </div>
    </Screen>
  );
}
