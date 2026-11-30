"use client";

import { useState } from "react";
import Link from "next/link";
import { contactMatches, type ContactPlan, type PlannedContact } from "@/lib/platform/contacts/plan";
import type { ContactPreview } from "@/lib/platform/contacts/load";

function Row({ row }: { row: PlannedContact }) {
  return (
    <li className="rounded-md border border-slate-200 p-3 text-sm">
      <p className="font-semibold text-brand-navy">{row.action === "update" ? "Update" : "Create"} · {row.givenName}</p>
      <p className="mt-1">{row.familyName}</p>
      <p className="text-slate-600">{row.organization || "No job description"} · {row.jobTitle}</p>
      {row.phone ? <p className="mt-1">{row.phone}</p> : <p className="mt-1 text-slate-500">No phone</p>}
      {row.email ? <p>{row.email}</p> : null}
      <p className="mt-2 flex gap-4">
        {row.tel ? <a href={row.tel} className="font-semibold text-brand-navy underline">Phone link</a> : null}
        {row.sms ? <a href={row.sms} className="font-semibold text-brand-navy underline">SMS link</a> : null}
      </p>
    </li>
  );
}

export function ContactsScreen({ preview, plan }: { preview: ContactPreview; plan: ContactPlan }) {
  const [query, setQuery] = useState("");
  const planned = plan.planned.filter((row) => contactMatches(row, query));
  const reformat = plan.reformat.filter((row) => contactMatches(row, query));
  const creates = planned.filter((row) => row.action === "create").length;
  const updates = planned.filter((row) => row.action === "update").length;
  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm"><Link href="/internal/platform/automations" className="font-semibold text-brand-navy underline">Automations</Link></p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">Tenant contacts</h1>
      <p className="mt-2 text-sm text-slate-600">Dry run only. Google Contacts is not changed, and nothing is texted or called. The phone and SMS lines are links.</p>
      <p className="mt-2 text-sm text-slate-600">{preview.note} {plan.reason}</p>
      <label className="mt-4 block text-sm font-semibold" htmlFor="contact-search">Search street number, street, suburb, or tenant</label>
      <input id="contact-search" value={query} onChange={(event) => setQuery(event.target.value)} className="mt-1 h-11 w-full rounded-md border border-slate-300 px-3 text-base" />
      <p className="mt-4 text-sm font-semibold">{creates} would be created, {updates} would be updated, {plan.skipped.length} skipped.</p>
      <ul className="mt-3 space-y-2">
        {planned.map((row) => <Row key={`${row.jobId}-${row.contactId}`} row={row} />)}
      </ul>
      {planned.length === 0 ? <p className="mt-3 text-sm text-slate-600">No contact matches that search.</p> : null}
      <h2 className="mt-6 text-base font-semibold">Old contacts to reformat</h2>
      <p className="mt-1 text-sm text-slate-600">Contacts Make already saved. The list is the update. Nothing is written.</p>
      <ul className="mt-3 space-y-2">
        {reformat.map((row) => <Row key={`old-${row.jobId}-${row.contactId}`} row={row} />)}
      </ul>
      {reformat.length === 0 ? <p className="mt-3 text-sm text-slate-600">No saved contact matches that search.</p> : null}
      <h2 className="mt-6 text-base font-semibold">Skipped</h2>
      <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">
        {plan.skipped.map((row) => <li key={`${row.jobId}-${row.name}`}>{row.name || "Contact"} · {row.reason}</li>)}
      </ul>
      <h2 className="mt-6 text-base font-semibold">When it would run</h2>
      <ul className="mt-2 list-disc pl-5 text-sm text-slate-700">
        {plan.trigger.map((line) => <li key={line}>{line}</li>)}
      </ul>
      <h2 className="mt-6 text-base font-semibold">Scope to go live</h2>
      <p className="mt-2 text-sm text-slate-700">{plan.scopeNote}</p>
    </div>
  );
}
