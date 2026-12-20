"use client";

import { useEffect, useMemo, useState } from "react";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { EmailHtmlPreview } from "@/components/jobs/email-preview";
import { ActionHint } from "@/components/jobs/action-hint";
import { choiceButtonClass } from "@/components/jobs/choice-style";
import { JobsButton, Screen, fieldClass } from "@/components/jobs/ui";
import {
  buildInvoiceEmail,
  invoiceBodyHtml,
  invoiceGalleryLine,
  invoiceGalleryMissing,
  invoiceMailDate,
  invoiceMailDefaults,
  invoiceSentLabel,
  invoiceShowsCompleteToggle,
  invoiceTestRecipient,
  type InvoiceMailTicks,
  type InvoiceMailVariant,
} from "@/lib/platform/billing/invoice-mail";
import type { QuoteCompany } from "@/lib/platform/billing/quote-mail";

export function InvoiceEmailReview({
  business,
  jobId,
  title,
  address,
  testJob,
  invoiceNumber,
  pdfUrl,
  greetingName,
  invoiceType = "general",
  pmEmail = "",
  pmName = "",
  alreadySent = false,
  sentAt = "",
  prefill,
  tone = "jobs",
  onBack,
  onSent,
}: {
  business: QuoteCompany;
  jobId: string;
  title: string;
  address: string;
  testJob: boolean;
  invoiceNumber: string;
  pdfUrl: string;
  greetingName: string;
  invoiceType?: string;
  pmEmail?: string;
  pmName?: string;
  alreadySent?: boolean;
  sentAt?: string;
  prefill?: Partial<Record<keyof InvoiceMailTicks, string>>;
  tone?: "jobs" | "desk";
  onBack: () => void;
  onSent?: () => void;
}) {
  const desk = tone === "desk";
  const textClass = desk ? "text-sm text-slate-900" : "text-base";
  const field = desk ? "min-h-11 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" : `${fieldClass} py-3`;
  const showToggle = invoiceShowsCompleteToggle(invoiceType);
  const [variant, setVariant] = useState<InvoiceMailVariant>(showToggle ? "complete" : "non-complete");
  const [ticks, setTicks] = useState<InvoiceMailTicks>(() => invoiceMailDefaults(showToggle ? "complete" : "non-complete"));
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const [dryNote, setDryNote] = useState("");
  const [galleryUrl, setGalleryUrl] = useState("");
  const [galleryChecked, setGalleryChecked] = useState(false);
  const date = invoiceMailDate("");
  const preview = useMemo(() => buildInvoiceEmail({
    company: business,
    variant,
    greetingName,
    address,
    date,
    ticks,
    type: invoiceType,
  }), [address, business, date, greetingName, invoiceType, ticks, variant]);

  useEffect(() => {
    let cancel = false;
    postJobs<{ url?: string }>("/jobs/api/invoice", {
      mode: "invoiceGallery",
      business,
      jobId,
      title,
      address,
    }).then((result) => {
      if (cancel) return;
      const url = result.url ?? "";
      setGalleryUrl(url);
      setGalleryChecked(true);
      if (!url) return;
      setTicks((current) => {
        if (current.gallery.text.includes("https://")) return current;
        return { ...current, gallery: { ...current.gallery, text: invoiceGalleryLine(url) } };
      });
    }).catch(() => { if (!cancel) setGalleryChecked(true); });
    return () => { cancel = true; };
  }, [address, business, jobId, title]);

  function choose(next: InvoiceMailVariant) {
    setVariant(next);
    setTicks((current) => {
      const fresh = invoiceMailDefaults(next);
      (Object.keys(fresh) as (keyof InvoiceMailTicks)[]).forEach((key) => {
        fresh[key] = { on: current[key].on, text: current[key].text || fresh[key].text };
      });
      return fresh;
    });
    setConfirm(false);
  }

  function toggle(key: keyof InvoiceMailTicks, on: boolean) {
    setTicks((current) => ({
      ...current,
      [key]: { on, text: current[key].text || (key === "gallery" && galleryUrl ? invoiceGalleryLine(galleryUrl) : prefill?.[key] || invoiceMailDefaults(variant)[key].text) },
    }));
    setConfirm(false);
  }

  async function suggest(key: keyof InvoiceMailTicks, label: string) {
    setBusy("Writing");
    setError("");
    try {
      const result = await postJobs<{ text: string }>("/jobs/api/invoice", {
        mode: "invoiceEmailSuggest",
        business,
        jobId,
        title,
        address,
        label,
        facts: [address, prefill?.[key] ?? "", ticks[key].text].filter(Boolean).join("\n"),
      });
      setTicks((current) => ({ ...current, [key]: { ...current[key], text: result.text || current[key].text } }));
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The line could not be written.");
    } finally {
      setBusy("");
    }
  }

  async function dryRun() {
    if (!testJob || sent || busy || alreadySent) return;
    setBusy("Checking");
    setError("");
    try {
      const result = await postJobs<{ message: string }>("/jobs/api/invoice", {
        mode: "invoiceSend",
        business,
        jobId,
        title,
        address,
        number: invoiceNumber,
        pdfUrl,
        variant,
        greetingName,
        date,
        ticks,
        type: invoiceType,
        dryRun: true,
      });
      setDryNote(result.message);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The dry run did not finish. Nothing was emailed.");
    } finally {
      setBusy("");
    }
  }

  async function send() {
    if (!confirm || sent || busy || alreadySent) return;
    setBusy("Sending");
    setError("");
    try {
      const result = await postJobs<{ message: string; sent: boolean }>("/jobs/api/invoice", {
        mode: "invoiceSend",
        business,
        jobId,
        title,
        address,
        number: invoiceNumber,
        pdfUrl,
        variant,
        greetingName,
        date,
        ticks,
        type: invoiceType,
        confirm: true,
      });
      setSent(result.message);
      onSent?.();
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The email was not sent.");
      setConfirm(false);
    } finally {
      setBusy("");
    }
  }

  const modules: { key: keyof InvoiceMailTicks; label: string }[] = [
    { key: "additional", label: "Additional work" },
    { key: "photos", label: "Site photos" },
    { key: "issues", label: "Issues noted" },
    { key: "custom", label: "Custom paragraph" },
    { key: "completed", label: "Completed list" },
    { key: "outstanding", label: "Outstanding list" },
    { key: "gallery", label: "Gallery link" },
  ];

  const action = (label: string, onClick: () => void, disabled = false) => desk
    ? <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" disabled={disabled} onClick={onClick}>{label}</button>
    : <JobsButton type="button" variant="outline" disabled={disabled} onClick={onClick}>{label}</JobsButton>;
  const body = (
      <div className={desk ? "flex flex-col gap-3" : "flex flex-col gap-4"}>
        <p className={textClass}>To: {testJob ? invoiceTestRecipient : pmEmail || "No property manager email"}</p>
        <p className={textClass}>Subject: {preview.subject}</p>
        {showToggle ? <div className="flex gap-2">
          {desk ? <button type="button" aria-pressed={variant === "complete"} className={choiceButtonClass(variant === "complete", "desk")} onClick={() => choose("complete")}>Complete</button> : <JobsButton type="button" aria-pressed={variant === "complete"} variant={variant === "complete" ? "solid" : "outline"} onClick={() => choose("complete")}>Complete</JobsButton>}
          {desk ? <button type="button" aria-pressed={variant === "non-complete"} className={choiceButtonClass(variant === "non-complete", "desk")} onClick={() => choose("non-complete")}>Non-complete</button> : <JobsButton type="button" aria-pressed={variant === "non-complete"} variant={variant === "non-complete" ? "solid" : "outline"} onClick={() => choose("non-complete")}>Non-complete</JobsButton>}
        </div> : null}
        {modules.map((item) => (
          <div key={item.key} className="flex flex-col gap-2">
            <label className={desk ? "flex items-center gap-2 text-sm text-slate-900" : "flex min-h-14 items-center gap-3 text-base"}>
              <input type="checkbox" className={desk ? "h-4 w-4 accent-slate-900" : "h-6 w-6 accent-black"} checked={ticks[item.key].on} onChange={(event) => toggle(item.key, event.target.checked)} />
              {item.label}
            </label>
            {item.key === "gallery" && galleryChecked && !galleryUrl ? <p className={textClass}>{invoiceGalleryMissing}</p> : null}
            {ticks[item.key].on ? (
              <>
                <textarea value={ticks[item.key].text} onChange={(event) => setTicks((current) => ({ ...current, [item.key]: { ...current[item.key], text: event.target.value } }))} rows={3} className={field} />
                {testJob ? action("Suggest", () => void suggest(item.key, item.label), busy !== "") : null}
              </>
            ) : null}
          </div>
        ))}
        <p className={textClass}>Attachment: {invoiceNumber || "tax invoice"}.pdf</p>
        <label className={desk ? "flex flex-col gap-1 text-xs font-medium text-slate-500" : "flex flex-col gap-2 text-base"}>
          Email
          <textarea readOnly value={preview.text} rows={16} className={field} />
          <EmailHtmlPreview text={preview.text} company={business} html={invoiceBodyHtml(preview.text, business)} />
        </label>
        {error ? <p className={textClass}>{error}</p> : null}
        {alreadySent ? <p className={textClass}>Already sent{invoiceSentLabel(sentAt) ? ` ${invoiceSentLabel(sentAt)}` : ""}. Nothing else will be sent.</p> : null}
        {dryNote ? <p className={textClass}>{dryNote}</p> : null}
        {sent ? <p className={textClass}>{sent}</p> : null}
        {!testJob && !pmEmail ? <p className={textClass}>This job has no property manager email. Send is off.</p> : null}
        {testJob && !alreadySent && !sent ? action("Dry run", () => void dryRun(), busy !== "") : null}
        {(testJob || pmEmail) && !alreadySent && !sent && !confirm ? (desk ? <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" disabled={busy !== "" || !pdfUrl} onClick={() => setConfirm(true)}>Send</button> : <JobsButton type="button" disabled={busy !== "" || !pdfUrl} onClick={() => setConfirm(true)}>Send</JobsButton>) : null}
        {(testJob || pmEmail) && !alreadySent && !sent && confirm ? (
          <>
            <p className={textClass}>Send once to {testJob ? invoiceTestRecipient : pmEmail}?</p>
            {desk ? <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" disabled={busy !== ""} onClick={() => void send()}>Send this email</button> : <JobsButton type="button" disabled={busy !== ""} onClick={() => void send()}>Send this email</JobsButton>}
            <ActionHint id="invoiceSend" />
            {action("Back", () => setConfirm(false))}
          </>
        ) : null}
      </div>
  );
  if (desk) return <div className="flex flex-col gap-3 text-sm text-slate-900"><button type="button" className="w-fit text-sm font-semibold text-slate-900 underline" onClick={onBack}>Back</button>{body}</div>;
  return (
    <Screen title="Tax invoice email" back={<button type="button" className="min-h-11 text-base font-semibold underline" onClick={onBack}>Back</button>}>
      {body}
    </Screen>
  );
}
