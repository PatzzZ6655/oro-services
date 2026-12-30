"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { contactMatches, type ContactPlan, type PlannedContact } from "@/lib/platform/contacts/plan";
import type { ContactPreview } from "@/lib/platform/contacts/load";

export type ContactsConnectionView = {
  configured: boolean;
  missing: string[];
  connected: boolean;
  count: number | null;
  readError: string;
};

function ContactRow({ row }: { row: PlannedContact }) {
  return (
    <div className="rounded-md border border-slate-200 p-3 text-sm">
      <p className="font-semibold text-brand-navy">{row.familyName}</p>
      <p className="mt-1">{row.givenName}</p>
      <p className="text-slate-600">{row.jobTitle}</p>
      {row.phone ? <p className="mt-1">{row.phone}</p> : null}
      {row.email ? <p>{row.email}</p> : null}
      <p className="mt-2 flex gap-4">
        {row.tel ? <a href={row.tel} className="font-semibold text-brand-navy underline">Phone link</a> : null}
        {row.sms ? <a href={row.sms} className="font-semibold text-brand-navy underline">SMS link</a> : null}
      </p>
    </div>
  );
}

function PhoneFind() {
  const [phone, setPhone] = useState("");
  const [result, setResult] = useState("");
  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setResult("");
    const response = await fetch("/internal/platform/contacts/lookup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone }),
    });
    const body = (await response.json().catch(() => null)) as { ready?: boolean; matches?: number; names?: string[]; error?: string } | null;
    if (!response.ok) {
      setResult(body?.error || "Google Contacts could not be read.");
      return;
    }
    if (body?.ready === false) {
      setResult("Phone search is not ready yet. The contact count still works.");
      return;
    }
    const matches = body?.matches ?? 0;
    const names = body?.names?.filter(Boolean).join(", ");
    setResult(matches === 0 ? "No contact with that phone." : `${matches} contact${matches === 1 ? "" : "s"}${names ? `: ${names}` : ""}.`);
  }
  return (
    <form onSubmit={onSubmit} className="mt-3 flex flex-wrap items-end gap-2">
      <label className="text-sm font-semibold" htmlFor="phone-find">Find by phone</label>
      <input id="phone-find" value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" className="h-11 min-w-48 flex-1 rounded-md border border-slate-300 px-3 text-base" />
      <button type="submit" className="h-11 rounded-md bg-brand-navy px-3 text-sm font-semibold text-white">Look up</button>
      {result ? <p className="w-full text-sm text-slate-700">{result}</p> : null}
    </form>
  );
}

function SaveNow({ jobId, live }: { jobId: string; live: boolean }) {
  const [result, setResult] = useState("");
  if (!live) return null;
  async function onClick() {
    setResult("");
    const response = await fetch("/internal/platform/contacts/save", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId }),
    });
    const body = (await response.json().catch(() => null)) as { reason?: string; error?: string } | null;
    setResult(body?.reason || body?.error || "That job was not saved.");
  }
  return (
    <div className="mt-2">
      <button type="button" onClick={onClick} className="h-10 rounded-md border border-brand-navy px-3 text-sm font-semibold text-brand-navy">Save now</button>
      {result ? <p className="mt-2 text-sm text-slate-800">{result}</p> : null}
    </div>
  );
}

export function ContactsScreen({ preview, plan, connection, notice, autosaveLive, directoryOnly = false }: { preview: ContactPreview; plan: ContactPlan; connection: ContactsConnectionView; notice: string; autosaveLive: boolean; directoryOnly?: boolean }) {
  const [query, setQuery] = useState("");
  const planned = plan.planned.filter((row) => contactMatches(row, query));
  const reformat = plan.reformat.filter((row) => contactMatches(row, query));
  const creates = plan.planned.filter((row) => row.action === "create").length;
  const updates = plan.planned.filter((row) => row.action === "update").length;
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm"><Link href="/internal/platform/automations" className="font-semibold text-brand-navy underline">Automations</Link></p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">{directoryOnly ? "Google Contacts" : "Tenant contacts"}</h1>
      {connection.connected ? (
        <div className="mt-3">
          <p className="text-sm font-semibold text-brand-navy">Connected{connection.count === null ? "" : ` · ${connection.count} Google contacts`}</p>
          {connection.readError ? <p className="mt-1 text-sm text-slate-600">{connection.readError}</p> : null}
          <PhoneFind />
        </div>
      ) : connection.configured ? (
        <p className="mt-3 text-sm"><a href="/internal/platform/contacts/connect" className="font-semibold text-brand-navy underline">Connect Google Contacts</a></p>
      ) : null}
      {notice === "setup" ? <p className="mt-2 text-sm text-slate-600">Google Contacts is not set up yet.</p> : null}
      {notice === "failed" || notice === "denied" || notice === "state" ? (
        <p className="mt-2 text-sm text-slate-600">{notice === "denied" ? "Google Contacts access was not granted." : notice === "state" ? "The connect link expired. Try again." : "Google Contacts could not be connected."}</p>
      ) : null}
      {directoryOnly ? <p className="mt-6 text-sm text-slate-600">For job contacts, use the <Link href="/jobs/list" className="font-semibold text-brand-navy underline">job list</Link>. Manual contact saving is retired.</p> : <>
      <label className="mt-4 block text-sm font-semibold" htmlFor="contact-search">Search street number, street, suburb, or tenant</label>
      <input id="contact-search" value={query} onChange={(event) => setQuery(event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3 text-base" />
      <ul className="mt-4 space-y-2">
        {planned.map((row, index) => {
          const first = planned.findIndex((item) => item.jobId === row.jobId) === index;
          return (
            <li key={`${row.jobId}-${row.contactId}`} className="list-none">
              {first ? <SaveNow jobId={row.jobId} live={autosaveLive} /> : null}
              <ContactRow row={row} />
            </li>
          );
        })}
      </ul>
      {autosaveLive ? preview.jobs.filter((job) => !planned.some((row) => row.jobId === job.id)).map((job) => (
        <div key={job.id} className="mt-3 rounded-md border border-slate-200 p-3 text-sm">
          <p className="font-semibold text-brand-navy">{job.title}</p>
          <SaveNow jobId={job.id} live />
        </div>
      )) : null}
      {planned.length === 0 ? <p className="mt-3 text-sm text-slate-600">No contact matches that search.</p> : null}
      <details className="mt-8">
        <summary className="cursor-pointer text-sm font-semibold text-brand-navy">Details (后台详情)</summary>
        <div className="mt-3 space-y-4 text-sm text-slate-700">
          <p>The phone and SMS lines are links. {autosaveLive ? "Saving is on." : "Saving is off until CONTACTS_AUTOSAVE_LIVE is turned on."} {preview.note}</p>
          <p>{creates} would be created, {updates} would be updated, {plan.skipped.length} skipped.</p>
          {connection.missing.length > 0 ? <p>Still to set: {connection.missing.join(", ")}.</p> : null}
          <h2 className="text-base font-semibold text-brand-navy">Old contacts to reformat</h2>
          <ul className="list-disc pl-5">
            {reformat.map((row) => <li key={`old-${row.jobId}-${row.contactId}`}>{row.givenName} · {row.familyName} · {row.jobTitle}</li>)}
          </ul>
          {reformat.length === 0 ? <p>No saved contact matches that search.</p> : null}
          <h2 className="text-base font-semibold text-brand-navy">Skipped</h2>
          <ul className="list-disc pl-5">
            {plan.skipped.map((row) => <li key={`${row.jobId}-${row.name}`}>{row.name || "Contact"} · {row.reason}</li>)}
          </ul>
          <h2 className="text-base font-semibold text-brand-navy">When it would run</h2>
          <ul className="list-disc pl-5">
            {plan.trigger.map((line) => <li key={line}>{line}</li>)}
          </ul>
          <p>Old contacts to reformat stay a list. They are not written.</p>
        </div>
      </details>
      </>}
    </div>
  );
}
