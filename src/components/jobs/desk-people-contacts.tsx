"use client";

import { useEffect, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { MutedValue, TenantMuteControls } from "@/components/jobs/tenant-mute";
import { formatPhone } from "@/lib/jobs-app/phones";
import type { JobContact } from "@/lib/jobs-app/job-record";
import type { Business } from "@/lib/jobs-app/types";
import { wrongEmailLabel, wrongPhoneLabel } from "@/lib/intro-chip";
import { hiddenName, hiddenPhone } from "@/lib/platform/jobs/edit";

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
      <div>
        <p className="text-xs font-medium text-slate-500">PM / agency</p>
        <p className="mt-0.5 text-sm text-slate-900">{pm || "—"}</p>
      </div>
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

function sameDeskTenant(left: DeskTenant, right: DeskTenant): boolean {
  const phone = (value: string) => value.replace(/\D/g, "");
  return left.name.trim().toLowerCase() === right.name.trim().toLowerCase()
    && phone(left.phone) === phone(right.phone)
    && left.email.trim().toLowerCase() === right.email.trim().toLowerCase();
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
  const phone = tenant.phone && !hiddenPhone(tenant.phone) ? formatPhone(tenant.phone) : "";
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-3">
      <div>
        <p className="text-xs font-medium text-slate-500">{label}</p>
        <p className="mt-0.5 text-sm text-slate-900">{name || "—"}</p>
      </div>
      <div>
        <p className="text-xs font-medium text-slate-500">Tenant phone</p>
        <p className="mt-0.5 text-sm text-slate-900">{phone ? <MutedValue value={phone} muted={tenant.phoneMuted} badge={wrongPhoneLabel} /> : "—"}</p>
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
        <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline" onClick={() => setAdding(true)}>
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
        initial={{ name: contact.name, phone: contact.phone, email: contact.email }}
        onCancel={() => setEditing(false)}
        onSaved={() => { setEditing(false); onSaved(); }}
      />
    );
  }
  const phone = contact.phone ? formatPhone(contact.phone) : "";
  return (
    <div className="text-sm text-slate-900">
      <p>{contact.name || "—"}</p>
      <p>{phone || "No phone"}{contact.email ? ` · ${contact.email}` : ""}</p>
      <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold text-slate-900 underline" onClick={() => setEditing(true)}>Edit</button>
    </div>
  );
}

function ContactForm({ role, business, jobId, address, pageId, initial, onCancel, onSaved }: {
  role: ExtraRole;
  business: Business;
  jobId: string;
  address: string;
  pageId?: string;
  initial?: { name: string; phone: string; email: string };
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        const body = pageId
          ? { action: "edit", business, jobId, pageId, role, name, phone, email, address }
          : { action: "add", business, jobId, role, name, phone, email, address };
        postJobs("/jobs/api/job", body)
          .then(() => onSaved())
          .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "The contact could not be saved."))
          .finally(() => setBusy(false));
      }}
    >
      <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Name" className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm text-slate-900" />
      <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Mobile" inputMode="tel" className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm text-slate-900" />
      <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email (optional)" inputMode="email" className="min-h-11 rounded-xl border border-slate-200 px-3 text-sm text-slate-900" />
      {error ? <p className="text-sm text-rose-800">{error}</p> : null}
      <div className="flex gap-3">
        <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center text-sm font-semibold text-slate-900 underline disabled:text-slate-400">Save</button>
        <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold text-slate-900 underline" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
