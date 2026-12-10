"use client";

import { useState } from "react";
import { StatusSmsChooser } from "@/components/sms/status-sms-chooser";
import { smsPickToChooser } from "@/lib/sms-chooser";
import type { SmsPick } from "@/lib/sms-job-pick";

export function JobSmsScreen({ initialJob = null, initialNote = "" }: { initialJob?: SmsPick | null; initialNote?: string }) {
  const [query, setQuery] = useState("");
  const [jobs, setJobs] = useState<SmsPick[]>([]);
  const [picked, setPicked] = useState<SmsPick | null>(initialJob);
  const [note, setNote] = useState(initialNote);
  const [pending, setPending] = useState(false);

  async function load(body: { q?: string; id?: string }) {
    setPending(true);
    setNote("");
    try {
      const response = await fetch("/internal/api/job-sms", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; jobs?: SmsPick[]; job?: SmsPick } | null;
      if (!response.ok || !payload?.ok) {
        setJobs([]);
        setNote(payload?.message || "The job list could not be loaded.");
        return;
      }
      if (payload.job) {
        setPicked(payload.job);
        setJobs([]);
        return;
      }
      setJobs(payload.jobs ?? []);
      if ((payload.jobs ?? []).length === 0) setNote("No job matched that search.");
    } catch {
      setNote("The job list could not be loaded.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-4 flex flex-col gap-4">
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setPicked(null);
          void load({ q: query });
        }}
      >
        <label className="text-sm font-medium text-slate-800" htmlFor="job-sms-search">
          Address or tenant
        </label>
        <input
          id="job-sms-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base"
          placeholder="Richmond or the tenant's name"
        />
        <button type="submit" className="min-h-12 rounded-2xl bg-brand-navy px-4 text-base font-semibold text-white" disabled={pending}>
          {pending ? "Searching" : "Search jobs"}
        </button>
      </form>
      {note ? <p className="text-sm text-slate-700">{note}</p> : null}
      {jobs.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {jobs.map((job) => (
            <li key={`${job.business}:${job.id}`}>
              <button
                type="button"
                onClick={() => void load({ id: job.id })}
                className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-left"
              >
                <span className="block text-base font-semibold text-slate-900">{job.address || job.title}</span>
                <span className="mt-1 block text-sm text-slate-600">
                  {job.tenantName || "No tenant"} · {job.status || "No status"} · {job.brand}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {picked ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 className="text-lg font-semibold text-brand-navy">{picked.address || picked.title}</h2>
          <p className="mt-1 text-sm text-slate-600">
            {picked.tenantName || "No tenant"}
            {picked.pmName ? ` · ${picked.pmName}` : ""} · {picked.status || "No status"}
          </p>
          {picked.vacant ? <p className="mt-1 text-sm font-semibold text-slate-800">Vacant, collect keys</p> : null}
          <div className="mt-4">
            <StatusSmsChooser key={picked.id} job={{ ...smsPickToChooser(picked), jobId: picked.id, area: picked.area, time: picked.time, visits: picked.visits }} />
          </div>
        </section>
      ) : null}
    </div>
  );
}
