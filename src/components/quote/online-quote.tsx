"use client";

import { useMemo, useState, type FormEvent } from "react";
import { centsToDollarString } from "@/lib/platform/service-catalogue/money";
import type { QuotePublicView } from "@/lib/platform/quotes/online/types";
import { QUOTE_PUBLIC_DECISION_ENABLED } from "@/lib/platform/quotes/online/decision-mode";

function money(cents: number): string {
  return `$${centsToDollarString(cents)}`;
}

function formatExpiry(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric" });
}

export function OnlineQuoteUnavailable({ message }: { message: string }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center px-5 py-10">
      <p className="text-sm font-semibold tracking-wide text-slate-500">ORO Services</p>
      <h1 className="mt-3 text-2xl font-semibold text-slate-950">Quotation unavailable</h1>
      <p className="mt-3 text-base text-slate-600">{message}</p>
    </main>
  );
}

export function OnlineQuotePage({ token, initial }: { token: string; initial: QuotePublicView }) {
  const [view, setView] = useState(initial);
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState(initial.available ? initial.snapshot.recipientEmail : "");
  const [poNumber, setPoNumber] = useState("");
  const [otp, setOtp] = useState("");
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"details" | "otp">("details");
  const [mode, setMode] = useState<"accept" | "decline">("accept");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");

  const accent = view.available && view.snapshot.billingEntity === "emporo" ? "text-brand-blue" : "text-brand-orange";
  const bar = view.available && view.snapshot.billingEntity === "emporo" ? "bg-brand-blue" : "bg-brand-orange";

  const totals = useMemo(() => {
    if (!view.available) return null;
    return view.snapshot;
  }, [view]);

  if (!view.available) return <OnlineQuoteUnavailable message={view.message} />;

  async function post(path: string, body: Record<string, unknown>) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; view?: QuotePublicView; sent?:boolean; liveSend?:boolean; dryRun?:boolean } | null;
    return { response, payload };
  }

  async function requestOtp(event: FormEvent) {
    event.preventDefault();
    setBusy("otp");
    setError("");
    setInfo("");
    try {
      const { response, payload } = await post(`/api/q/${encodeURIComponent(token)}/otp`, { email: signerEmail });
      if (!response.ok || payload?.sent!==true || payload?.liveSend!==true || payload?.dryRun===true) {
        setError(payload?.message || "Verification email is currently unavailable.");
        return;
      }
      setStep("otp");
      setInfo("A 6-digit verification code was sent to that email. It expires in 10 minutes.");
    } catch {
      setError("The verification code could not be sent.");
    } finally {
      setBusy("");
    }
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    setBusy(mode);
    setError("");
    try {
      const path = mode === "accept" ? `/api/q/${encodeURIComponent(token)}/accept` : `/api/q/${encodeURIComponent(token)}/decline`;
      const { response, payload } = await post(path, {
        signerName,
        signerEmail,
        poNumber,
        note,
        otp,
      });
      if (!response.ok || !payload?.view) {
        setError(payload?.message || "That decision could not be saved.");
        return;
      }
      setView(payload.view);
    } catch {
      setError("That decision could not be saved.");
    } finally {
      setBusy("");
    }
  }

  const decided = view.state === "accepted" || view.state === "declined";

  return (
    <main className="mx-auto min-h-dvh max-w-4xl bg-white px-5 py-8 text-slate-900 sm:px-10 md:py-12 print:py-0">
      <div className="sticky top-0 z-10 -mx-5 mb-6 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-5 py-3 backdrop-blur sm:-mx-10 sm:px-10 print:hidden">
        <span className="text-sm font-semibold truncate">{view.snapshot.quoteNumber || "Quotation"}</span>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={()=>window.print()} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Print</button>
          {view.snapshot.formalPdf?<a className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white" href={`/api/q/${encodeURIComponent(token)}/pdf`} download>Download PDF</a>:null}
          {!decided&&QUOTE_PUBLIC_DECISION_ENABLED?<a href="#quote-decision" className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Accept or decline</a>:null}
        </div>
      </div>
      <div className={`h-1.5 w-16 rounded-full ${bar}`} />
      <p className="mt-5 text-sm font-semibold tracking-wide text-slate-500">ORO Services</p>
      <h1 className={`mt-2 text-2xl font-semibold ${accent}`}>{view.snapshot.tradingName}</h1>
      <p className="mt-1 text-sm text-slate-600">{view.snapshot.legalName}</p>
      <p className="text-sm text-slate-600">ABN {view.snapshot.abn}</p>
      <p className="text-sm text-slate-600">{view.snapshot.email}</p>

      <section className="mt-6 rounded-2xl border border-slate-200 bg-slate-50 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Quotation</p>
        <p className="mt-1 text-lg font-semibold">{view.snapshot.quoteNumber || "Quotation"}</p>
        {view.snapshot.customerName ? <p className="mt-2 text-sm">{view.snapshot.customerName}</p> : null}
        {view.snapshot.address ? <p className="text-sm text-slate-600">{view.snapshot.address}</p> : null}
        {view.snapshot.formalDetails?.issueDate?<p className="mt-2 text-sm text-slate-600">Issued {formatExpiry(view.snapshot.formalDetails.issueDate)}</p>:null}
        <p className="mt-2 text-sm text-slate-600">Valid until {view.snapshot.formalPdf?new Date(Date.parse(view.snapshot.expiresAt)-1).toLocaleDateString("en-AU",{timeZone:"Australia/Melbourne",day:"numeric",month:"long",year:"numeric"}):formatExpiry(view.snapshot.expiresAt)}</p>
      </section>

      {view.snapshot.formalPdf?<section className="mt-5 rounded-2xl border border-slate-200 p-4">
        <a className="block rounded-xl border border-slate-900 px-4 py-3 text-center text-sm font-semibold" href={`/api/q/${encodeURIComponent(token)}/pdf`} download>Download formal quotation PDF</a>
        <p className="mt-2 text-sm text-slate-600">The PDF is the complete quotation. The summary below does not replace its conditions.</p>
      </section>:null}
      <section className="mt-6">
        <h2 className="text-base font-semibold">{view.snapshot.formalDetails?"Service overview":"Scope of work"}</h2>
        <div className="mt-2 space-y-1 text-sm leading-6 text-slate-700">
          {view.scopeLines.length === 0 ? <p>Scope as listed on this quotation.</p> : view.scopeLines.map((line,i) => <p className="whitespace-pre-line" key={i}>{line}</p>)}
        </div>
      </section>

      {view.snapshot.formalDetails?.sections.filter(section=>["Scope of works","Inclusions","Exclusions"].includes(section.heading)).map(section=><section key={section.heading} className="mt-6 border-t border-slate-200 pt-5"><h2 className="text-base font-semibold">{section.heading}</h2><div className="mt-2 whitespace-pre-line text-sm leading-6 text-slate-700">{section.text}</div></section>)}
      <section className="mt-6">
        <h2 className="text-base font-semibold">Pricing</h2>
        <ul className="mt-3 divide-y divide-slate-200 rounded-2xl border border-slate-200">
          {view.snapshot.lineItems.map((line) => (
            <li key={`${line.label}-${line.amountExGstCents}`} className="flex items-start justify-between gap-4 px-4 py-3 text-sm">
              <span>{line.label}</span>
              <span className="shrink-0 tabular-nums">{money(line.amountExGstCents)} ex GST</span>
            </li>
          ))}
        </ul>
        {totals ? (
          <dl className="mt-4 space-y-1 text-sm">
            <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{money(totals.subtotalExGstCents)}</dd></div>
            <div className="flex justify-between"><dt>GST</dt><dd className="tabular-nums">{money(totals.gstCents)}</dd></div>
            <div className="flex justify-between text-base font-semibold"><dt>Total inc GST</dt><dd className="tabular-nums">{money(totals.totalIncGstCents)}</dd></div>
          </dl>
        ) : null}
      </section>

      {view.snapshot.formalDetails?.sections.filter(section=>!["Scope of works","Inclusions","Exclusions"].includes(section.heading)).map(section=><section key={section.heading} className="mt-6 border-t border-slate-200 pt-5"><h2 className="text-base font-semibold">{section.heading}</h2><div className="mt-2 whitespace-pre-line text-sm leading-6 text-slate-700">{section.text}</div></section>)}
      <section className="mt-6">
        <h2 className="text-base font-semibold">Terms</h2>
        <p className="mt-2 text-sm leading-6 text-slate-600">{view.snapshot.termsSummary}</p>
      </section>

      {decided ? (
        <section className="mt-8 rounded-2xl border border-slate-200 p-4">
          <h2 className="text-base font-semibold">{view.state === "accepted" ? "Quotation accepted" : "Quotation declined"}</h2>
          <p className="mt-2 text-sm text-slate-600">
            {view.receipt?.signerName ? `${view.receipt.signerName} · ` : ""}
            {view.receipt?.signerEmail}
          </p>
          {view.receipt?.poNumber ? <p className="mt-1 text-sm text-slate-600">PO {view.receipt.poNumber}</p> : null}
          {view.receipt?.decidedAt ? <p className="mt-1 text-sm text-slate-500">{formatExpiry(view.receipt.decidedAt)}</p> : null}
        </section>
      ) : !QUOTE_PUBLIC_DECISION_ENABLED ? (
        <section className="mt-8 rounded-2xl border border-slate-200 p-4">
          <h2 className="text-base font-semibold">Confirm your quotation</h2>
          <p className="mt-2 text-sm text-slate-600">Please reply to your quotation email with your approval or purchase order. Online acceptance is not available yet.</p>
        </section>
      ) : (
        <section id="quote-decision" className="mt-8 scroll-mt-24 rounded-2xl border border-slate-200 p-4 print:hidden">
          <h2 className="text-base font-semibold">Accept and sign off</h2>
          <p className="mt-2 text-sm text-slate-600">{view.snapshot.formalPdf?"Review the formal PDF before signing. Confirm with a verification code sent to the quotation email.":"Confirm with a verification code sent to the quotation email."}</p>
          {step === "details" ? (
            <form className="mt-4 space-y-3" onSubmit={requestOtp}>
              <label className="block text-sm font-medium">
                Signer name
                <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base" value={signerName} onChange={(event) => setSignerName(event.target.value)} required />
              </label>
              <label className="block text-sm font-medium">
                Signer email
                <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base" type="email" value={signerEmail} onChange={(event) => setSignerEmail(event.target.value)} required />
              </label>
              <label className="block text-sm font-medium">
                PO number <span className="font-normal text-slate-500">(optional)</span>
                <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base" value={poNumber} onChange={(event) => setPoNumber(event.target.value)} />
              </label>
              <div className="flex gap-2">
                <button type="button" className={`flex-1 rounded-xl px-3 py-3 text-sm font-semibold text-white ${mode === "accept" ? "bg-black" : "bg-slate-400"}`} onClick={() => setMode("accept")}>Accept</button>
                <button type="button" className={`flex-1 rounded-xl px-3 py-3 text-sm font-semibold ${mode === "decline" ? "bg-black text-white" : "border border-slate-300"}`} onClick={() => setMode("decline")}>Decline</button>
              </div>
              {mode === "decline" ? (
                <label className="block text-sm font-medium">
                  Note <span className="font-normal text-slate-500">(optional)</span>
                  <textarea className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base" value={note} onChange={(event) => setNote(event.target.value)} rows={3} />
                </label>
              ) : null}
              <button className="w-full rounded-xl bg-black px-4 py-3 text-base font-semibold text-white disabled:opacity-40" disabled={Boolean(busy)} type="submit">
                {busy === "otp" ? "Sending code…" : "Request verification code"}
              </button>
            </form>
          ) : (
            <form className="mt-4 space-y-3" onSubmit={confirm}>
              <label className="block text-sm font-medium">
                6-digit verification code
                <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-3 text-base tracking-[0.3em]" inputMode="numeric" pattern="\d{6}" maxLength={6} value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))} required />
              </label>
              <button className="w-full rounded-xl bg-black px-4 py-3 text-base font-semibold text-white disabled:opacity-40" disabled={Boolean(busy)} type="submit">
                {busy ? "Saving…" : mode === "accept" ? "Confirm acceptance" : "Confirm decline"}
              </button>
              <button className="w-full text-sm font-semibold underline" type="button" onClick={() => setStep("details")}>Back</button>
            </form>
          )}
          {info ? <p className="mt-3 text-sm text-slate-600">{info}</p> : null}
          {error ? <p className="mt-3 text-sm text-red-700">{error}</p> : null}
        </section>
      )}
    </main>
  );
}
