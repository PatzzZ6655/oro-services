"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { InvoiceEmailReview } from "@/components/jobs/invoice-email";
import { InvoiceReminderReview } from "@/components/jobs/invoice-reminder";
import { invoiceSentPhrase } from "@/lib/platform/billing/invoice-mail";
import { invoicePaidPhrase } from "@/lib/platform/billing/invoice-paid";
import { melbourneIssueDate } from "@/lib/platform/billing/invoice-copy";
import { overdueLabel, reminderIsDue } from "@/lib/platform/billing/invoice-reminder";
import { InvoiceWizard } from "@/components/jobs/invoice-wizard";
import { contactDisplay, contactSaved, type JobContact, type JobRecord } from "@/lib/jobs-app/job-record";
import { guidedNext, nextNeighbourProgress, roleLabel, contactRoles, type ContactRole } from "@/lib/jobs-app/contact-groups";
import { jobHasInstalment, listPlaceholder } from "@/lib/jobs-app/invoice";
import { isDepartStyleTestJob } from "@/lib/jobs-app/leave-test";
import { quotingStatus, showsQuotePdfCheck, type StoredEmail } from "@/lib/platform/billing/quote-flow";
import { mapsHref } from "@/lib/jobs-app/address";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { ErrorBanner, redBorder } from "@/components/jobs/field-error";
import { ActionHint } from "@/components/jobs/action-hint";
import { NextStepCard } from "@/components/jobs/next-step-card";
import { BackLink, JobsButton, Screen, Spinner, dateTimeFieldClass, fieldClass } from "@/components/jobs/ui";
import { firstContactChooserHref } from "@/lib/jobs-app/skip-continue";
import { jobNextView, jobStepLinks, type InvoiceProgress, type QuoteProgress } from "@/lib/jobs-app/next-step";
import { stageLine } from "@/lib/job-status/stage";
import type { JobFamily } from "@/lib/platform/jobs/job-link";

const groups: { role: ContactRole; title: string }[] = [
  { role: "tenant", title: "Tenants" },
  { role: "owner", title: "Owner" },
  { role: "neighbour", title: "Neighbours" },
  { role: "other", title: "Other" },
];

type ListedInvoice = {
  id: string;
  invoiceNumber: string;
  docId: string;
  docUrl: string;
  pdfUrl: string;
  amountEx: string;
  amountInc: string;
  dueDate: string;
  issueDate?: string;
  sent?: boolean;
  sentAt?: string;
  paidAt?: string;
  invoiceType?: string;
  reminderSentAt?: string;
};

type ListedQuote = {
  pageId: string;
  quoteId: string;
  docId: string;
  docUrl: string;
  status: string;
  source?: string;
  description?: string;
  amountEx?: string;
  amountInc?: string;
  emailText?: string;
  pdfUrl?: string;
};

export function JobRecordScreen({ id, business }: { id: string; business: Business }) {
  const router = useRouter();
  const invoiceAsked = useSearchParams().get("invoice") === "1";
  const [job, setJob] = useState<JobRecord | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [role, setRole] = useState<ContactRole>("tenant");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [pickup, setPickup] = useState("");
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState("");
  const [quotes, setQuotes] = useState<ListedQuote[]>([]);
  const [invoices, setInvoices] = useState<ListedInvoice[]>([]);
  const [invoicesLoaded, setInvoicesLoaded] = useState(false);
  const [invoiceLive, setInvoiceLive] = useState(false);
  const [quotesLoaded, setQuotesLoaded] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);
  const [invoiceKey, setInvoiceKey] = useState(0);
  const [emailFor, setEmailFor] = useState("");
  const [reminderFor, setReminderFor] = useState("");
  const [bookingAllowed, setBookingAllowed] = useState(false);
  const [quoteFirst, setQuoteFirst] = useState(false);
  const [family, setFamily] = useState<JobFamily | null>(null);
  const [quoteQuery, setQuoteQuery] = useState("");
  const [quoteVariation, setQuoteVariation] = useState(false);
  const [emails, setEmails] = useState<StoredEmail[]>([]);
  const [importQuote, setImportQuote] = useState<{ text: string; lines: { label: string; amount: string }[] } | null>(null);
  const invoiceWasOpen = useRef(false);
  const jobRef = useRef(job);
  jobRef.current = job;

  const refreshInvoices = useCallback((loaded: JobRecord) => {
    const test = isDepartStyleTestJob({ title: loaded.title, address: loaded.address, phones: loaded.contacts.map((contact) => contact.phone) });
    const invoicesRequest = postJobs<{ invoices?: ListedInvoice[]; live?: boolean }>("/jobs/api/invoice", {
      mode: "invoiceList",
      business,
      jobId: id,
      title: loaded.title,
      address: loaded.address,
      phones: loaded.contacts.map((contact) => contact.phone),
    }).then((listed) => {
      setInvoiceLive(listed.live === true);
      return listed.invoices ?? [];
    }).catch(() => [] as ListedInvoice[]);
    const quotesRequest = postJobs<{ quotes?: ListedQuote[]; driveConnected?: boolean; decision?: boolean; variation?: boolean }>("/jobs/api/quote", {
      mode: "quoteList",
      business,
      jobId: id,
      title: loaded.title,
      address: loaded.address,
      phones: loaded.contacts.map((contact) => contact.phone),
    }).then((listed) => listed).catch(() => null);
    void Promise.all([invoicesRequest, quotesRequest]).then(([invoiceRows, quoteList]) => {
      setInvoices(invoiceRows);
      setInvoicesLoaded(true);
      if (quoteList) {
        setQuotes(quoteList.quotes ?? []);
        setQuoteVariation(quoteList.variation === true);
      }
      setQuotesLoaded(true);
    });
  }, [business, id]);

  async function load(): Promise<JobRecord | null> {
    const data = await postJobs<{ job: JobRecord; bookingAllowed?: boolean; quoteFirst?: boolean; family?: JobFamily }>("/jobs/api/job", { action: "load", business, jobId: id });
    setJob(data.job);
    setBookingAllowed(data.bookingAllowed === true);
    setQuoteFirst(data.quoteFirst === true);
    setFamily(data.family ?? null);
    setPickup(data.job.keyPickupDate.slice(0, 10));
    return data.job;
  }

  useEffect(() => {
    let cancel = false;
    setInvoicesLoaded(false);
    setQuotesLoaded(false);
    load()
      .then((loaded) => {
        if (!loaded || cancel) return;
        refreshInvoices(loaded);
      })
      .catch((reason: unknown) => { if (!cancel) setError(reason instanceof JobsClientError ? reason.message : "That job could not be read."); });
    return () => { cancel = true; };
  }, [business, id, refreshInvoices]);

  useEffect(() => {
    if (!invoiceAsked || invoiceWasOpen.current || !job) return;
    const ready = invoiceLive || isDepartStyleTestJob({ title: job.title, address: job.address, phones: job.contacts.map((contact) => contact.phone) });
    if (!ready) return;
    invoiceWasOpen.current = true;
    setInvoiceOpen(true);
  }, [invoiceAsked, invoiceLive, job]);

  useEffect(() => {
    if (invoiceOpen) {
      invoiceWasOpen.current = true;
      return;
    }
    const current = jobRef.current;
    if (!invoiceWasOpen.current || !current) return;
    invoiceWasOpen.current = false;
    router.refresh();
    refreshInvoices(current);
  }, [invoiceOpen, refreshInvoices, router]);

  useEffect(() => {
    const refresh = () => {
      const current = jobRef.current;
      if (!current || document.visibilityState === "hidden") return;
      refreshInvoices(current);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshInvoices]);

  async function run(action: string, extra: Record<string, unknown>, label: string): Promise<boolean> {
    setBusy(label);
    setError("");
    setFailed("");
    setNote("");
    try {
      const result = await postJobs<{ skipped?: boolean; sync?: string }>("/jobs/api/job", { action, business, jobId: id, ...extra });
      if (result.skipped || result.sync === "skipped") setNote("Saved here. The Make connection is not switched on yet.");
      else if (action === "add") setNote("Contact saved.");
      await load();
      return true;
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The server did not reply. Try again.");
      setFailed(action);
      return false;
    } finally {
      setBusy("");
    }
  }

  if (!job && !error) return <Screen title="Job"><Spinner label="Opening" /></Screen>;
  if (!job) return <Screen title="Job" back={<BackLink href="/jobs" />}><ErrorBanner message={error || "That job could not be read."} /></Screen>;

  const testInvoice = isDepartStyleTestJob({ title: job.title, address: job.address, phones: job.contacts.map((contact) => contact.phone) });
  const emailInvoice = emailFor ? invoices.find((invoice) => invoice.id === emailFor) : undefined;
  const reminderInvoice = reminderFor ? invoices.find((invoice) => invoice.id === reminderFor) : undefined;
  if (reminderInvoice && testInvoice && !invoiceOpen) {
    return (
      <InvoiceReminderReview
        business={business}
        jobId={id}
        title={job.title}
        address={job.address || job.title}
        invoiceNumber={reminderInvoice.invoiceNumber}
        pdfUrl={reminderInvoice.pdfUrl}
        testJob={testInvoice}
        pmEmail={job.pmEmail}
        onSent={() => refreshInvoices(job)}
        onBack={() => { setReminderFor(""); refreshInvoices(job); }}
      />
    );
  }

  if (emailInvoice && testInvoice && !invoiceOpen) {
    const tenant = job.contacts.find((contact) => contact.role === "tenant")?.name || job.customer || job.title;
    return (
      <InvoiceEmailReview
        business={business}
        jobId={id}
        title={job.title}
        address={job.address || job.title}
        testJob
        invoiceNumber={emailInvoice.invoiceNumber}
        pdfUrl={emailInvoice.pdfUrl}
        greetingName={testInvoice ? tenant : job.customer || tenant}
        invoiceType={emailInvoice.invoiceType ?? ""}
        pmEmail={job.pmEmail}
        pmName={job.customer}
        alreadySent={emailInvoice.sent === true}
        sentAt={emailInvoice.sentAt ?? ""}
        onSent={() => refreshInvoices(job)}
        onBack={() => { setEmailFor(""); refreshInvoices(job); }}
      />
    );
  }

  if (invoiceOpen && (testInvoice || invoiceLive)) {
    return (
      <InvoiceWizard
        key={invoiceKey}
        business={business}
        jobId={id}
        clientName={job.customer || job.title}
        address={job.address || job.title}
        pmEmail={job.pmEmail}
        testJob={testInvoice}
        liveInvoice={invoiceLive && !testInvoice}
        showFinal={jobHasInstalment(invoices.map((invoice) => invoice.invoiceType ?? ""))}
        fresh
        onBack={() => setInvoiceOpen(false)}
        onDone={() => setInvoiceOpen(false)}
        onEmailed={() => refreshInvoices(job)}
      />
    );
  }

  const guide = guidedNext(job.status, job.vacant);
  const nextNeighbour = nextNeighbourProgress(job.neighbour);

  return (
    <Screen title="Job" back={<BackLink href="/jobs" />}>
      <header className="flex flex-col gap-1">
        <p className="text-sm">{businessLabel(business)}</p>
        <a href={mapsHref(job.address)} className="text-2xl font-semibold underline">{job.address || job.title}</a>
        <p className="text-base">{stageLine(job.status, { chaseStep: job.chaseStep })}{job.scheduled ? ` · ${job.scheduled.slice(0, 10)}` : ""}</p>
        {job.vacant || family?.access === "vacant" ? <p className="text-sm font-semibold">Vacant</p> : null}
        {family?.parent ? <a className="text-sm font-semibold underline" href={`/jobs/job/${family.parent.jobId}?business=${business}`}>Parent · {family.parent.stage || family.parent.address || "Open"}</a> : null}
        {family && family.children.length > 0 ? (
          <ul className="mt-2 flex flex-col gap-1">
            {family.children.map((child) => (
              <li key={child.jobId}><a className="text-sm underline" href={`/jobs/job/${child.jobId}?business=${business}`}>{child.address || child.title} · {child.stage}</a></li>
            ))}
          </ul>
        ) : null}
      </header>
      <NextStepCard
        jobId={id}
        business={business}
        onSent={() => void load()}
        onSkip={(step) => {
          void postJobs("/jobs/api/job", { action: "skipStep", business, jobId: id, step }).then(() => load()).catch(() => setError("That step was not skipped. Nothing was sent."));
        }}
        view={jobNextView(stepFacts(job, {
          bookingAllowed,
          quoteFirst,
          quoteState: quoteProgress(job.status, quotes, quoteVariation),
          invoiceState: invoiceProgress(invoices),
          invoiceReady: testInvoice || invoiceLive,
          smsHref: tenantSmsHref(job, business),
          vacant: family?.access === "vacant",
          neighbour: family?.neighbour === true,
        }), jobStepLinks({ jobId: id, business, smsHref: tenantSmsHref(job, business), bookingAllowed }))}
      />
      {listPlaceholder(quotesLoaded, quotes.length) !== "empty" ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Quotes</h2>
          {listPlaceholder(quotesLoaded, quotes.length) === "loading" ? <p className="text-sm">Loading quotes</p> : <label className="flex flex-col gap-1 text-base">
            Search quotes
            <input value={quoteQuery} onChange={(event) => setQuoteQuery(event.target.value)} placeholder="Quote number or description" className={fieldClass} />
          </label>}
          {quotesLoaded ? quotes.filter((quote) => {
            const needle = quoteQuery.trim().toLowerCase();
            if (!needle) return true;
            return [quote.quoteId, quote.description, quote.emailText, job.address].join("\n").toLowerCase().includes(needle);
          }).map((quote) => (
            <div key={quote.pageId} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
              <p className="text-base font-semibold">{quote.quoteId || "Draft"} · {quote.status || "draft"}</p>
              {quote.amountEx ? <p className="text-base">${quote.amountEx} ex GST · ${quote.amountInc} incl GST</p> : null}
              {quote.description ? <p className="text-base">{quote.description}</p> : null}
              {quote.emailText ? <textarea readOnly value={quote.emailText} rows={8} className={`${fieldClass} py-3`} /> : null}
              {quote.pdfUrl ? <a key={quote.pdfUrl} href={quote.pdfUrl} className="inline-flex min-h-11 w-fit items-center self-start text-base font-semibold underline" target="_blank" rel="noopener noreferrer">PDF</a> : null}
              {quote.quoteId && showsQuotePdfCheck(job.title, job.address) && quote.status === "draft" ? (
                <>
                  <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void postJobs<{ message: string }>("/jobs/api/quote", { mode: "quoteMarkSent", business, jobId: id, title: job.title, address: job.address, number: quote.quoteId }).then((result) => { setNote(result.message); setQuotes((current) => current.map((item) => item.pageId === quote.pageId ? { ...item, status: "sent" } : item)); }).catch(() => setError("The shadow quote was not updated."))}>
                    Mark sent
                  </JobsButton>
                  <ActionHint id="quoteMarkSent" />
                </>
              ) : null}
            </div>
          )) : null}
        </section>
      ) : null}
      {testInvoice || invoiceLive ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">Invoices</h2>
          {listPlaceholder(invoicesLoaded, invoices.length) === "loading" ? <p className="text-sm">Loading invoices</p> : null}
          {listPlaceholder(invoicesLoaded, invoices.length) === "empty" ? <p className="text-sm">No invoice yet.</p> : null}
          <JobsButton type="button" onClick={() => { setInvoiceKey((current) => current + 1); setInvoiceOpen(true); }}>Tax Invoice</JobsButton>
          <ActionHint id="openInvoice" />
          {invoices.map((invoice) => (
            <div key={invoice.id} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
              <p className="text-base font-semibold">{invoice.invoiceNumber || "Invoice"}{invoice.dueDate ? ` · due ${invoice.dueDate}` : ""}{invoice.paidAt ? ` · ${invoicePaidPhrase(invoice.paidAt)}` : invoice.sent ? ` · ${invoiceSentPhrase(invoice.sentAt)}` : ""}{overdueLabel({ dueDate: invoice.dueDate, today: melbourneIssueDate(new Date()), sent: invoice.sent === true, paid: Boolean(invoice.paidAt) }) ? ` · ${overdueLabel({ dueDate: invoice.dueDate, today: melbourneIssueDate(new Date()), sent: invoice.sent === true, paid: Boolean(invoice.paidAt) })}` : ""}{invoice.reminderSentAt ? ` · Reminder sent ${invoice.reminderSentAt}` : ""}</p>
              {invoice.amountEx || invoice.amountInc ? <p className="text-base">{invoice.amountEx ? `${invoice.amountEx} ex GST` : ""}{invoice.amountInc ? ` · ${invoice.amountInc} incl GST` : ""}</p> : null}
              {invoice.pdfUrl ? <a key={invoice.pdfUrl} href={invoice.pdfUrl} className="inline-flex min-h-11 w-fit items-center self-start text-base font-semibold underline" target="_blank" rel="noopener noreferrer">PDF</a> : null}
              {invoice.pdfUrl ? <><JobsButton type="button" variant="outline" onClick={() => setEmailFor(invoice.id)}>Prepare email</JobsButton><ActionHint id="invoicePrepare" /></> : null}
              {reminderIsDue({ type: invoice.invoiceType ?? "", issueDate: invoice.issueDate ?? "", sentAt: invoice.sentAt ?? "", today: melbourneIssueDate(new Date()), sent: invoice.sent === true, paid: Boolean(invoice.paidAt), reminded: Boolean(invoice.reminderSentAt) }) ? <><JobsButton type="button" variant="outline" onClick={() => setReminderFor(invoice.id)}>Prepare reminder</JobsButton><ActionHint id="invoiceReminder" /></> : null}
            </div>
          ))}
        </section>
      ) : null}
      <QuoteEntry
        prominent={quotingStatus(job.status)}
        href={`/jobs/job/${id}/quote?business=${business}&title=${encodeURIComponent(job.title)}&address=${encodeURIComponent(job.address)}&customer=${encodeURIComponent(job.customer)}&description=${encodeURIComponent(job.description)}`}
        busy={Boolean(busy)}
        emails={emails}
        imported={importQuote}
        onImport={async () => {
          try {
            const listed = await postJobs<{ emails: StoredEmail[] }>("/jobs/api/quote", { mode: "quoteEmails", business, jobId: id, title: job.title, address: job.address, description: job.description });
            setEmails(listed.emails);
            if (listed.emails.length === 0) setNote("No stored email on this job.");
          } catch (reason) {
            setError(reason instanceof JobsClientError ? reason.message : "The email could not be read.");
          }
        }}
        onPick={async (email) => {
          const split = await postJobs<{ quote: { text: string; lines: { label: string; amount: string }[] } }>("/jobs/api/quote", { mode: "quoteImport", business, jobId: id, title: job.title, address: job.address, email: email.body });
          setImportQuote({ text: split.quote.text, lines: split.quote.lines });
        }}
        onConfirm={async () => {
          if (!importQuote) return;
          await postJobs("/jobs/api/quote", { mode: "quoteImportSave", business, jobId: id, title: job.title, address: job.address, email: importQuote.text });
          setNote("Quote saved from the email. Nothing was sent.");
          setImportQuote(null);
        }}
      />
      {guide ? (
        <section className="rounded-2xl border border-black p-4">
          <p className="text-base">{guide.text}</p>
          {guide.nextStatus ? (
            <>
            <JobsButton type="button" className="mt-3" disabled={Boolean(busy)} onClick={() => void run("status", { status: guide.nextStatus }, "Saving")}>
              Confirm {guide.nextStatus}
            </JobsButton>
            <ActionHint id="confirmChase" />
            </>
          ) : null}
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        <p className="text-sm font-semibold">Neighbour contacted: {job.neighbour}</p>
        {nextNeighbour ? (
          <>
          <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void run("neighbour", { current: job.neighbour }, "Saving")}>
            Confirm {nextNeighbour}
          </JobsButton>
          <ActionHint id="neighbour" />
          </>
        ) : null}
      </section>
      {groups.map((group) => {
        const people = job.contacts.filter((contact) => contact.role === group.role);
        if (job.vacant && (group.role === "tenant" || group.role === "owner")) return null;
        return (
          <section key={group.role} className="flex flex-col gap-2">
            <h2 className="text-lg font-semibold">{group.title}</h2>
            {people.length === 0 ? <p className="text-base">None yet.</p> : null}
            {people.map((contact) => (
              <ContactRow
                key={contact.pageId}
                contact={contact}
                address={job.address}
                busy={busy}
                onSave={(fields) => void run("edit", { pageId: contact.pageId, address: job.address, ...fields }, "Saving")}
                onRemove={() => void run("remove", { pageId: contact.pageId }, "Removing")}
              />
            ))}
          </section>
        );
      })}
      <form
        className={failed === "add" ? "flex flex-col gap-3 rounded-2xl border border-red-600 p-4" : "flex flex-col gap-3"}
        onSubmit={(event) => {
          event.preventDefault();
          void run("add", { role, name, phone, email, address: job.address }, "Saving").then((saved) => {
            if (!saved) return;
            setName("");
            setPhone("");
            setEmail("");
          });
        }}
      >
        <h2 className="text-lg font-semibold">Add contact</h2>
        <select value={role} onChange={(event) => setRole(contactRoleValue(event.target.value))} className={redBorder(fieldClass, failed === "add")}>
          {contactRoles.map((item) => <option key={item} value={item}>{roleLabel(item)}</option>)}
        </select>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" className={redBorder(fieldClass, failed === "add")} />
        <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Mobile" inputMode="tel" className={redBorder(fieldClass, failed === "add")} />
        <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email (optional)" inputMode="email" className={redBorder(fieldClass, failed === "add")} />
        <JobsButton type="submit" disabled={Boolean(busy)}>Add</JobsButton>
        <ActionHint id="addContact" />
        {failed === "add" ? <ErrorBanner message={error} /> : null}
      </form>
      <section className="flex flex-col gap-3 rounded-2xl border border-black p-4">
        <label className="flex min-h-14 items-center gap-3 text-base">
          <input type="checkbox" className="h-6 w-6 accent-black" checked={job.vacant} onChange={(event) => void run("vacant", { vacant: event.target.checked, date: pickup }, "Saving")} />
          Vacant, collect keys
        </label>
        <ActionHint id="vacant" />
        {job.vacant ? (
          <>
            <input type="date" value={pickup} onChange={(event) => setPickup(event.target.value)} className={dateTimeFieldClass} />
            <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void run("keyEmail", { address: job.address, brand: businessLabel(business), pmFirstName: job.customer.split(" ")[0] ?? "", pickupDate: pickup }, "Sending")}>
              Send key pickup email
            </JobsButton>
            <ActionHint id="keyEmail" />
            <p className="text-sm">Key email: {job.keyEmailStatus || "none"}</p>
            <label className="flex min-h-14 items-center gap-3 text-base">
              <input type="checkbox" className="h-6 w-6 accent-black" checked={job.keysReturned} onChange={(event) => void run("keys", { returned: event.target.checked }, "Saving")} />
              Keys returned{job.keysReturnedAt ? ` · ${job.keysReturnedAt.slice(0, 16).replace("T", " ")}` : ""}
            </label>
          </>
        ) : null}
      </section>
      <Link href={`/jobs/job/${id}/sms?business=${business}`} className="flex min-h-14 items-center justify-center rounded-2xl bg-black text-lg font-semibold text-white">
        Text this job
      </Link>
      <ActionHint id="textJob" />
      {note ? <p className="text-base">{note}</p> : null}
      {failed !== "add" ? <ErrorBanner message={error} /> : null}
      {busy ? <p className="text-base">{busy}</p> : null}
    </Screen>
  );
}

function QuoteEntry({
  prominent,
  href,
  busy,
  emails,
  imported,
  onImport,
  onPick,
  onConfirm,
}: {
  prominent: boolean;
  href: string;
  busy: boolean;
  emails: StoredEmail[];
  imported: { text: string; lines: { label: string; amount: string }[] } | null;
  onImport: () => Promise<void>;
  onPick: (email: StoredEmail) => Promise<void>;
  onConfirm: () => Promise<void>;
}) {
  const button = <a href={href} className="flex min-h-14 items-center justify-center rounded-2xl bg-black px-4 text-lg font-semibold text-white">Create Quote</a>;
  const extra = (
    <div className="flex flex-col gap-2">
      {prominent ? null : <a href={href} className="text-base font-semibold underline">Create Quote</a>}
      <JobsButton type="button" variant="outline" disabled={busy} onClick={() => void onImport()}>Import quote from email</JobsButton>
      {emails.length === 0 ? null : emails.map((email) => (
        <button key={email.id} type="button" className="min-h-11 rounded-2xl border border-black px-3 text-left text-base" onClick={() => void onPick(email)}>{email.subject || email.id}</button>
      ))}
      {imported ? (
        <div className="rounded-2xl border border-black p-3 text-sm">
          <p className="whitespace-pre-wrap">{imported.text}</p>
          <JobsButton type="button" className="mt-3" onClick={() => void onConfirm()}>Confirm and save</JobsButton>
        </div>
      ) : null}
    </div>
  );
  if (prominent) return <div className="flex flex-col gap-3">{button}{extra}</div>;
  return <details className="rounded-2xl border border-black p-4"><summary className="cursor-pointer text-base font-semibold">More</summary><div className="mt-3">{extra}</div></details>;
}

function contactRoleValue(value: string): ContactRole {
  return contactRoles.includes(value as ContactRole) ? (value as ContactRole) : "tenant";
}

function ContactRow({
  contact,
  address,
  busy,
  onSave,
  onRemove,
}: {
  contact: JobContact;
  address: string;
  busy: string;
  onSave: (fields: { role: ContactRole; name: string; phone: string; email: string }) => void;
  onRemove: () => void;
}) {
  const saved = contactSaved(contact.googleStatus);
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState<ContactRole>(contact.role);
  const [name, setName] = useState(contact.name);
  const [phone, setPhone] = useState(contact.phone);
  const [email, setEmail] = useState(contact.email);
  return (
    <div className="rounded-2xl border border-black p-3">
      <p className="text-base font-semibold">{contact.name || roleLabel(contact.role)}</p>
      <p className="text-sm">{contact.phone}{contact.email ? ` · ${contact.email}` : ""}</p>
      <p className="text-sm">{saved ? "Saved in Google" : contact.googleStatus === "pending" || !contact.googleStatus ? "saving contact" : contact.googleStatus}</p>
      <p className="text-sm text-neutral-600">{contactDisplay(contact, address)}</p>
      {editing ? (
        <div className="mt-3 flex flex-col gap-3">
          <select value={role} onChange={(event) => setRole(contactRoleValue(event.target.value))} className={fieldClass}>
            {contactRoles.map((item) => <option key={item} value={item}>{roleLabel(item)}</option>)}
          </select>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" className={fieldClass} />
          <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Mobile" inputMode="tel" className={fieldClass} />
          <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email (optional)" inputMode="email" className={fieldClass} />
          <JobsButton type="button" disabled={Boolean(busy)} onClick={() => { onSave({ role, name, phone, email }); setEditing(false); }}>Save</JobsButton>
          <JobsButton type="button" variant="outline" disabled={Boolean(busy)} onClick={() => setEditing(false)}>Cancel</JobsButton>
        </div>
      ) : (
        <div className="mt-2 flex gap-4">
          <button type="button" className="min-h-11 text-base underline" disabled={Boolean(busy)} onClick={() => setEditing(true)}>Edit</button>
          <button type="button" className="min-h-11 text-base underline" disabled={Boolean(busy)} onClick={onRemove}>Remove</button>
        </div>
      )}
    </div>
  );
}

function tenantSmsHref(job: JobRecord, business: Business): string {
  const people = job.contacts.filter((contact) => contact.role === "tenant" && contact.phone.trim());
  const first = people[0];
  if (!first) return "";
  return firstContactChooserHref({
    status: job.status,
    jobId: job.jobId,
    business,
    name: first.name,
    address: job.address,
    brand: businessLabel(business),
    phone: first.phone,
    pmName: job.customer,
    pmPhone: job.pmPhone,
    agency: job.customer,
    tenants: people,
    description: job.description,
  });
}

function quoteProgress(status: string, quotes: ListedQuote[], variation: boolean): QuoteProgress {
  if (quotes.some((quote) => quote.status === "accepted")) return "accepted";
  if (variation || quotes.some((quote) => quote.status === "variation")) return "variation";
  if (quotes.some((quote) => quote.status === "sent")) return "sent";
  if (quotes.length > 0) return "draft";
  if (/quot|variation/i.test(status)) return "none";
  return "";
}

function invoiceProgress(invoices: ListedInvoice[]): InvoiceProgress {
  if (invoices.some((invoice) => invoice.paidAt)) return "paid";
  if (invoices.some((invoice) => invoice.sent)) return "sent";
  if (invoices.length > 0) return "draft";
  return "none";
}

function stepFacts(job: JobRecord, extra: {
  bookingAllowed: boolean;
  quoteState: QuoteProgress;
  quoteFirst?: boolean;
  invoiceState: InvoiceProgress;
  invoiceReady: boolean;
  smsHref: string;
  vacant?: boolean;
  neighbour?: boolean;
}) {
  return {
    status: job.status,
    createdAt: job.createdAt,
    introStatus: job.introEmailStatus,
    introAt: job.introEmailAt,
    emailThreadId: job.emailThreadId,
    emailMsgId: job.emailMsgId,
    scheduled: job.scheduled,
    departedAt: job.departedAt,
    visitDepartedAt: job.visitDepartedAt,
    completedAt: job.completedAt,
    completionEmailed: job.completionEmailed,
    smsOpenedAt: job.firstBookingAt,
    quoteState: extra.quoteState,
    quoteFirst: extra.quoteFirst,
    invoiceState: extra.invoiceState,
    bookingAllowed: extra.bookingAllowed,
    hasTenantPhone: Boolean(extra.smsHref),
    hasTenantEmail: job.contacts.some((contact) => contact.role === "tenant" && contact.email.includes("@")),
    vacant: job.vacant || extra.vacant,
    neighbourInvolved: extra.neighbour,
    invoiceReady: extra.invoiceReady,
    introSkippedAt: job.introSkippedAt,
    smsSkippedAt: job.smsSkippedAt,
    bookSkippedAt: job.bookSkippedAt,
    chaseStep: job.chaseStep,
  };
}
