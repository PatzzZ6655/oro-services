"use client";

import { useEffect, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { PhoneValue, TenantPhoneValue } from "@/components/jobs/phone-value";
import { MutedValue, TenantMuteControls } from "@/components/jobs/tenant-mute";
import type { JobContact } from "@/lib/jobs-app/job-record";
import type { Business } from "@/lib/jobs-app/types";
import { wrongEmailLabel, wrongPhoneLabel } from "@/lib/intro-chip";
import { hiddenName } from "@/lib/platform/jobs/edit";
import { sameDeskTenant } from "@/lib/jobs-app/desk-tenants";
import type { TemporarySuggestion } from "@/lib/jobs-app/temporary-contact";
import { TemporaryBadge } from "@/components/jobs/temporary-badge";

type DeskTenant = {
  pageId: string;
  name: string;
  phone: string;
  email: string;
  phoneMuted?: boolean;
  emailMuted?: boolean;
};

type TenantFallback = {
  name: string;
  phone: string;
  email: string;
  phoneMuted?: boolean;
  emailMuted?: boolean;
};

type ExtraRole = "neighbour" | "other";

const labels: Record<ExtraRole, string> = {
  neighbour: "Neighbour",
  other: "Temporary contact",
};

export function DeskPeopleContacts({ business, jobId, address, pmEmail, pm, bounced, fallback }: { business: Business; jobId: string; address: string; pmEmail?: string; pm: string; bounced?: boolean; fallback: TenantFallback }) {
  const [contacts, setContacts] = useState<JobContact[] | null>(null);
  const [loadedPmEmail, setLoadedPmEmail] = useState(pmEmail ?? "");
  const [bounceRecipient, setBounceRecipient] = useState("");
  const [error, setError] = useState("");

  async function reload() {
    const loaded = await postJobs<{ job: { contacts: JobContact[]; pmEmail?: string; introBounceRecipient?: string } }>("/jobs/api/job", { action: "load", business, jobId });
    setContacts(loaded.job.contacts ?? []);
    setLoadedPmEmail(loaded.job.pmEmail || pmEmail || "");
    setBounceRecipient(loaded.job.introBounceRecipient ?? "");
  }

  useEffect(() => {
    let cancel = false;
    setContacts(null);
    setError("");
    postJobs<{ job: { contacts: JobContact[]; pmEmail?: string; introBounceRecipient?: string } }>("/jobs/api/job", { action: "load", business, jobId })
      .then((loaded) => {
        if (cancel) return;
        setContacts(loaded.job.contacts ?? []);
        setLoadedPmEmail(loaded.job.pmEmail || pmEmail || "");
        setBounceRecipient(loaded.job.introBounceRecipient ?? "");
      })
      .catch(() => { if (!cancel) setError("Contacts could not be loaded."); });
    return () => { cancel = true; };
  }, [business, jobId, pmEmail]);

  const linked = (contacts ?? []).filter((contact) => contact.role === "tenant");
  const tenants: DeskTenant[] = [];
  for (const contact of linked) {
    const next = { pageId: contact.pageId, name: contact.name, phone: contact.phone, email: contact.email, phoneMuted: contact.phoneMuted, emailMuted: contact.emailMuted };
    if (tenants.some((tenant) => sameDeskTenant(tenant, next))) continue;
    tenants.push(next);
  }
  if (tenants.length === 0 && (contacts !== null || error)) tenants.push({ pageId: "fallback", ...fallback });

  return (
    <div className="col-span-2 flex flex-col gap-3">
      {error ? <p className="text-sm text-rose-800">{error}</p> : null}
      <div>
        <p className="text-xs font-medium text-slate-500">PM / agency</p>
        <p className="mt-0.5 text-sm text-slate-900">{pm || "—"}</p>
      </div>
      {contacts === null && !error ? <p className="text-sm text-slate-500">Loading tenants</p> : null}
      {tenants.map((tenant, index) => (
        <DeskTenantBlock
          key={tenant.pageId || `${tenant.name}-${index}`}
          tenant={tenant}
          label={tenants.length > 1 ? `Tenant ${index + 1}` : "Tenant"}
          business={business}
          jobId={jobId}
          address={address}
          pmEmail={loadedPmEmail}
          bounced={Boolean(bounced) && (!bounceRecipient || bounceRecipient.trim().toLowerCase() === tenant.email.trim().toLowerCase())}
          onChanged={() => void reload().catch(() => setError("Contacts could not be loaded."))}
        />
      ))}
      {(["neighbour", "other"] as const).map((role) => (
        <ExtraContacts
          key={role}
          role={role}
          business={business}
          jobId={jobId}
          address={address}
          contacts={(contacts ?? []).filter((contact) => contact.role === role)}
          onSaved={() => void reload().catch(() => setError("Contacts could not be loaded."))}
        />
      ))}
    </div>
  );
}

function DeskTenantBlock({ tenant, label, business, jobId, address, pmEmail, bounced, onChanged }: {
  tenant: DeskTenant;
  label: string;
  business: Business;
  jobId: string;
  address: string;
  pmEmail: string;
  bounced: boolean;
  onChanged: () => void;
}) {
  const name = hiddenName(tenant.name) ? "" : tenant.name;
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-3">
      <div>
        <p className="text-xs font-medium text-slate-500">{label}</p>
        <p className="mt-0.5 text-sm text-slate-900">{name || "—"}</p>
      </div>
      <div>
        <p className="text-xs font-medium text-slate-500">Tenant phone</p>
        <p className="mt-0.5 text-sm text-slate-900"><TenantPhoneValue phone={tenant.phone} muted={tenant.phoneMuted} /></p>
      </div>
      <div className="col-span-2">
        <p className="text-xs font-medium text-slate-500">Tenant email</p>
        <p className="mt-0.5 text-sm text-slate-900">{tenant.email ? <MutedValue value={tenant.email} muted={tenant.emailMuted} badge={wrongEmailLabel} /> : "—"}</p>
      </div>
      <TenantMuteControls
        business={business}
        jobId={jobId}
        address={address}
        tenantName={tenant.name}
        phone={tenant.phone}
        email={tenant.email}
        phoneMuted={tenant.phoneMuted}
        emailMuted={tenant.emailMuted}
        pmEmail={pmEmail}
        bounced={bounced}
        onChanged={onChanged}
        tone="desk"
      />
    </div>
  );
}

function ExtraContacts({ role, business, jobId, address, contacts, onSaved }: {
  role: ExtraRole;
  business: Business;
  jobId: string;
  address: string;
  contacts: JobContact[];
  onSaved: () => void;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs font-medium text-slate-500">{labels[role]}</p>
      {contacts.length === 0 ? <p className="mt-0.5 text-sm text-slate-900">—</p> : null}
      {contacts.map((contact) => (
        <ContactEditor key={contact.pageId} contact={contact} role={role} business={business} jobId={jobId} address={address} onSaved={onSaved} />
      ))}
      {adding ? (
        <ContactForm
          role={role}
          business={business}
          jobId={jobId}
          address={address}
          onCancel={() => setAdding(false)}
          onSaved={() => { setAdding(false); onSaved(); }}
        />
      ) : (
        <button type="button" className="inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900" onClick={() => setAdding(true)}>
          Add {labels[role].toLowerCase()}
        </button>
      )}
    </div>
  );
}

function ContactEditor({ contact, role, business, jobId, address, onSaved }: {
  contact: JobContact;
  role: ExtraRole;
  business: Business;
  jobId: string;
  address: string;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <ContactForm
        role={role}
        business={business}
        jobId={jobId}
        address={address}
        pageId={contact.pageId}
        initial={{ name: contact.name, phone: contact.phone, email: contact.email, note: contact.note ?? "" }}
        onCancel={() => setEditing(false)}
        onSaved={() => { setEditing(false); onSaved(); }}
      />
    );
  }
  return (
    <div className="text-sm text-slate-900">
      <p className="flex flex-wrap items-center gap-2">{role === "other" ? <TemporaryBadge business={business} note={contact.note} /> : null}<span>{contact.name || "—"}</span></p>
      <p>{contact.phone ? <PhoneValue value={contact.phone} muted={contact.phoneMuted} badge={wrongPhoneLabel} /> : "No phone"}{contact.email ? ` · ${contact.email}` : ""}</p>
      <button type="button" className="inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900" onClick={() => setEditing(true)}>Edit</button>
    </div>
  );
}

function ContactForm({ role, business, jobId, address, pageId, initial, onCancel, onSaved }: {
  role: ExtraRole;
  business: Business;
  jobId: string;
  address: string;
  pageId?: string;
  initial?: { name: string; phone: string; email: string; note?: string };
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [suggestions, setSuggestions] = useState<TemporarySuggestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (pageId || role !== "other") return;
    let cancel = false;
    postJobs<{ suggestions?: TemporarySuggestion[] }>("/jobs/api/job", { action: "temporarySuggestions", business, jobId })
      .then((loaded) => { if (!cancel) setSuggestions(loaded.suggestions ?? []); })
      .catch(() => { if (!cancel) setSuggestions([]); });
    return () => { cancel = true; };
  }, [business, jobId, pageId, role]);
  function save(next: { name: string; phone: string; email: string; note: string }, existingId?: string) {
    setBusy(true);
    setError("");
    const body = existingId
      ? { action: "edit", business, jobId, pageId: existingId, role, name: next.name, phone: next.phone, email: next.email, note: next.note, address }
      : { action: "add", business, jobId, role, name: next.name, phone: next.phone, email: next.email, note: next.note, address };
    postJobs("/jobs/api/job", body)
      .then(() => onSaved())
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "The contact could not be saved."))
      .finally(() => setBusy(false));
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save({ name, phone, email, note }, pageId);
      }}
    >
      {!pageId && role === "other" && suggestions.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-slate-500">Reuse from same address</p>
          {suggestions.map((item) => (
            <button
              key={`${item.phone}-${item.name}`}
              type="button"
              disabled={busy}
              className="inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-left text-sm font-semibold text-slate-900 disabled:text-slate-400"
              onClick={() => save({ name: item.name, phone: item.phone, email: item.email, note: item.note })}
            >
              <TemporaryBadge business={business} note={item.note} />
              <span>{item.name || "Temporary contact"}{item.phone ? ` · ${item.phone}` : ""}</span>
            </button>
          ))}
        </div>
      ) : null}
      <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm text-slate-900" />
      <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Mobile" inputMode="tel" className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm text-slate-900" />
      <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email (optional)" inputMode="email" className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm text-slate-900" />
      {role === "other" ? <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="Note / relation (optional)" className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm text-slate-900" /> : null}
      {error ? <p className="text-sm text-rose-800">{error}</p> : null}
      <div className="flex gap-3">
        <button type="submit" disabled={busy} className="inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900 disabled:text-slate-400">Save</button>
        <button type="button" className="inline-flex min-h-11 w-fit cursor-pointer items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-900" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
