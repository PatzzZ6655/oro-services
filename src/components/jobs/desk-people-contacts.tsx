"use client";

import { useEffect, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { formatPhone } from "@/lib/jobs-app/phones";
import type { JobContact } from "@/lib/jobs-app/job-record";
import type { Business } from "@/lib/jobs-app/types";

type ExtraRole = "neighbour" | "other";

const labels: Record<ExtraRole, string> = {
  neighbour: "Neighbour",
  other: "Temporary contact",
};

export function DeskPeopleContacts({ business, jobId, address }: { business: Business; jobId: string; address: string }) {
  const [contacts, setContacts] = useState<JobContact[] | null>(null);
  const [error, setError] = useState("");

  async function reload() {
    const loaded = await postJobs<{ job: { contacts: JobContact[] } }>("/jobs/api/job", { action: "load", business, jobId });
    setContacts(loaded.job.contacts ?? []);
  }

  useEffect(() => {
    let cancel = false;
    setContacts(null);
    setError("");
    postJobs<{ job: { contacts: JobContact[] } }>("/jobs/api/job", { action: "load", business, jobId })
      .then((loaded) => { if (!cancel) setContacts(loaded.job.contacts ?? []); })
      .catch(() => { if (!cancel) setError("Contacts could not be loaded."); });
    return () => { cancel = true; };
  }, [business, jobId]);

  return (
    <div className="col-span-2 flex flex-col gap-3">
      {error ? <p className="text-sm text-rose-800">{error}</p> : null}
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
      {contacts.length === 0 ? <p className="text-sm text-slate-900">—</p> : null}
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
        <button type="button" className="inline-flex min-h-11 w-fit items-center text-sm font-semibold text-slate-900 underline" onClick={() => setAdding(true)}>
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
