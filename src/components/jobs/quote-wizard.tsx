"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { ReviseBox } from "@/components/jobs/revise-box";
import { Alert, JobsButton, JobsLink, Screen, Spinner, fieldClass } from "@/components/jobs/ui";
import { appendQuoteNote, type QuoteSections } from "@/lib/jobs-app/draft-copy";
import type { Business } from "@/lib/jobs-app/types";

type Kind = "rough" | "inspection";
type Pricing = "one" | "two";

const empty = (): QuoteSections => ({
  serviceOverview: "",
  workItems: [
    { title: "", desc: "" },
    { title: "", desc: "" },
    { title: "", desc: "" },
  ],
  materials: "",
  notes: ["", "", ""],
});

export function QuoteWizard({ business, jobId, title, address, customer, initialNotes = "", photos = "", pmText = "", createEnabled = false }: { business: Business; jobId: string; title: string; address: string; customer: string; initialNotes?: string; photos?: "" | "before"; pmText?: string; createEnabled?: boolean }) {
  const router = useRouter();
  const [kind, setKind] = useState<Kind>("rough");
  const [pricing, setPricing] = useState<Pricing>("one");
  const [brief, setBrief] = useState(initialNotes);
  const [sections, setSections] = useState<QuoteSections>(empty);
  const [step, setStep] = useState<"ask" | "edit" | "ready">("ask");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [rounds, setRounds] = useState(0);
  const [channel, setChannel] = useState<"word" | "email">("word");
  const [emailText, setEmailText] = useState("");
  const [docUrl, setDocUrl] = useState("");
  const [quoteId, setQuoteId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [errorLink, setErrorLink] = useState("");

  function fail(reason: unknown) {
    if (reason instanceof JobsClientError && reason.status === 401) {
      router.push("/jobs/login");
      return;
    }
    setErrorLink(reason instanceof JobsClientError ? reason.notionUrl : "");
    setQuoteId(reason instanceof JobsClientError ? reason.quoteId : "");
    setDocUrl(reason instanceof JobsClientError ? reason.docUrl : "");
    setError(reason instanceof JobsClientError ? reason.message : "The server did not reply. Try again.");
  }

  async function draft() {
    setBusy("Drafting the quote");
    setError("");
    setErrorLink("");
    try {
      const result = await postJobs<{ sections: QuoteSections; suggestions?: string[] }>("/jobs/api/quote", {
        mode: "quoteDraft",
        business,
        jobId,
        title,
        kind,
        pricing,
        brief,
        photos,
        pmText,
      });
      setSections(result.sections);
      setSuggestions(result.suggestions ?? []);
      setStep("edit");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function revise(note: string) {
    setBusy("Rewriting");
    setError("");
    setErrorLink("");
    try {
      const result = await postJobs<{ sections: QuoteSections; suggestions?: string[] }>("/jobs/api/quote", {
        mode: "quoteRevise",
        business,
        jobId,
        title,
        brief,
        message: note,
        sections,
      });
      setSections(result.sections);
      setSuggestions(result.suggestions ?? []);
      setRounds((count) => count + 1);
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function emailQuote() {
    setBusy("Writing the email quote");
    setError("");
    try {
      const result = await postJobs<{ quote: { text: string }; saved: boolean; sent: boolean }>("/jobs/api/quote", {
        mode: "quoteEmail",
        business,
        jobId,
        title,
        address,
        customer,
        kind,
        pricing,
        brief,
        phone: "",
      });
      setEmailText(result.quote.text);
      setMessage(result.saved ? "Saved on the shadow quote. Nothing was sent." : "Nothing was sent. Copy the text if you want to send it yourself.");
      setStep("ready");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  async function create() {
    setBusy("Creating the quote");
    setError("");
    setErrorLink("");
    setQuoteId("");
    setDocUrl("");
    try {
      const result = await postJobs<{ status: string; quoteId?: string; docUrl: string; message: string }>("/jobs/api/quote", {
        mode: "quoteCreate",
        business,
        jobId,
        title,
        address,
        customer,
        pricing,
        sections,
      });
      setQuoteId(result.quoteId ?? "");
      setDocUrl(result.docUrl);
      setMessage(result.message);
      setStep("ready");
    } catch (reason) {
      fail(reason);
    } finally {
      setBusy("");
    }
  }

  function setItem(index: number, field: "title" | "desc", value: string) {
    setSections((current) => ({
      ...current,
      workItems: current.workItems.map((item, itemIndex) => (itemIndex === index ? { ...item, [field]: value } : item)),
    }));
  }

  return (
    <Screen title="Quote" back={<a href={`/jobs/job/${jobId}?business=${business}`} className="min-h-11 text-base font-semibold underline">Job</a>}>
      {busy ? <Spinner label={busy} /> : null}
      {error ? (
        <Alert>
          {error}
          {quoteId ? <> Quote {quoteId}.</> : null}
          {errorLink ? (
            <>
              {" "}
              <a href={errorLink} className="font-semibold underline" target="_blank" rel="noopener noreferrer">Open the Notion quote page</a>
            </>
          ) : null}
          {docUrl ? (
            <>
              {" "}
              <a href={docUrl} className="font-semibold underline" target="_blank" rel="noopener noreferrer">Open doc</a>
            </>
          ) : null}
        </Alert>
      ) : null}
      {step === "ask" && !busy ? (
        <div className="flex flex-col gap-3">
          <p className="text-base">{title || address}</p>
          <JobsButton type="button" variant={kind === "rough" ? "solid" : "outline"} onClick={() => setKind("rough")}>Rough quote</JobsButton>
          <JobsButton type="button" variant={kind === "inspection" ? "solid" : "outline"} onClick={() => setKind("inspection")}>After inspection</JobsButton>
          <JobsButton type="button" variant={pricing === "one" ? "solid" : "outline"} onClick={() => setPricing("one")}>One price</JobsButton>
          <JobsButton type="button" variant={pricing === "two" ? "solid" : "outline"} onClick={() => setPricing("two")}>Two options</JobsButton>
          <JobsButton type="button" variant={channel === "word" ? "solid" : "outline"} onClick={() => setChannel("word")}>Word quote</JobsButton>
          <JobsButton type="button" variant={channel === "email" ? "solid" : "outline"} onClick={() => setChannel("email")}>Email quote</JobsButton>
          <label className="flex flex-col gap-2 text-base">
            Notes
            <textarea value={brief} onChange={(event) => setBrief(event.target.value)} rows={6} className={`${fieldClass} min-h-40 py-3`} placeholder="Work order, or what you saw on site" />
          </label>
          <JobsButton type="button" onClick={() => void (channel === "email" ? emailQuote() : draft())}>{channel === "email" ? "Write email quote" : "Draft with AI"}</JobsButton>
        </div>
      ) : null}
      {step === "edit" && !busy ? (
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-2 text-base">
            Service overview
            <textarea value={sections.serviceOverview} onChange={(event) => setSections({ ...sections, serviceOverview: event.target.value })} rows={4} className={`${fieldClass} py-3`} />
          </label>
          {sections.workItems.map((item, index) => (
            <div key={index} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
              <p className="text-base font-semibold">Work item {index + 1}</p>
              <input value={item.title} onChange={(event) => setItem(index, "title", event.target.value)} placeholder="Title" className={fieldClass} />
              <textarea value={item.desc} onChange={(event) => setItem(index, "desc", event.target.value)} rows={3} className={`${fieldClass} py-3`} />
            </div>
          ))}
          <label className="flex flex-col gap-2 text-base">
            Main materials
            <textarea value={sections.materials} onChange={(event) => setSections({ ...sections, materials: event.target.value })} rows={2} className={`${fieldClass} py-3`} />
          </label>
          {sections.notes.map((note, index) => (
            <label key={index} className="flex flex-col gap-2 text-base">
              Note {index + 1}
              <textarea value={note} onChange={(event) => setSections({ ...sections, notes: sections.notes.map((row, item) => (item === index ? event.target.value : row)) })} rows={2} className={`${fieldClass} py-3`} />
            </label>
          ))}
          {suggestions.length > 0 ? (
            <div className="flex flex-col gap-2">
              <p className="text-lg font-semibold">Suggested additions</p>
              {suggestions.map((item) => (
                <button
                  key={item}
                  type="button"
                  className="min-h-11 rounded-2xl border border-black px-3 text-left text-base"
                  onClick={() => {
                    setSections((current) => ({ ...current, notes: appendQuoteNote(current.notes, item) }));
                    setSuggestions((current) => current.filter((row) => row !== item));
                  }}
                >
                  {item}
                </button>
              ))}
            </div>
          ) : null}
          <p className="text-sm">Amounts, rates, and hours stay blank.</p>
          <ReviseBox busy={false} rounds={rounds} onRevise={(note) => void revise(note)} />
          {createEnabled ? null : <p className="text-base">Create is switched off. The quote draft stays on this screen.</p>}
          <JobsButton type="button" disabled={!createEnabled} onClick={() => void create()}>Create</JobsButton>
        </div>
      ) : null}
      {step === "ready" && !busy ? (
        <div className="flex flex-col gap-4">
          <p className="text-lg font-semibold">{message || "Quote draft is ready."}</p>
          {emailText ? <textarea readOnly value={emailText} rows={10} className={`${fieldClass} py-3`} /> : null}
          {quoteId ? <p className="text-base">{quoteId}</p> : null}
          {docUrl ? <JobsLink href={docUrl} variant="outline">Open doc</JobsLink> : null}
        </div>
      ) : null}
    </Screen>
  );
}
