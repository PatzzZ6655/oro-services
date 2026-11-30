"use client";

import { useEffect, useMemo, useState } from "react";
import { asConstructedBusinessDays, authorities, feeReview, feeYear, gasPortal, scenarios, stepsFor, type AuthorityId, type ScenarioId, type StepRule } from "@/lib/field-tools/water-steps-rules";
import { authorityFromWater, reminderState, unverifiedLabel, type WaterJob, type WaterJobSummary } from "@/lib/field-tools/water-steps";

const fieldClass =
  "mt-1 w-full min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-navy";

function emptyJob(): WaterJob {
  return {
    id: crypto.randomUUID(),
    address: "",
    authority: "sew",
    scenario: "sewer",
    councilName: "",
    distributor: "",
    ticks: {},
    applicationNumber: "",
    pic: "",
    approvalRef: "",
    worksFinished: "",
    notes: "",
    updatedAt: "",
  };
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function WaterStepsForm() {
  const [job, setJob] = useState<WaterJob>(emptyJob);
  const [jobs, setJobs] = useState<WaterJobSummary[]>([]);
  const [lookup, setLookup] = useState("");
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState("");
  const steps = useMemo(() => stepsFor(job.authority, job.scenario), [job.authority, job.scenario]);
  const reminder = reminderState(job.worksFinished, todayIso());
  const gas = job.distributor ? gasPortal(job.distributor) : null;

  useEffect(() => {
    void fetch("/internal/api/field-tools/steps", { headers: { accept: "application/json" } })
      .then((response) => response.json())
      .then((body: { ok?: boolean; jobs?: WaterJobSummary[]; message?: string }) => {
        if (body.ok && body.jobs) setJobs(body.jobs);
        else if (body.message) setMessage(body.message);
      })
      .catch(() => setMessage("Water steps aren't connected."));
  }, []);

  useEffect(() => {
    if (!job.address) return;
    const handle = setTimeout(() => {
      void fetch("/internal/api/field-tools/steps", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ job }),
      })
        .then((response) => response.json())
        .then((body: { ok?: boolean; updatedAt?: string; message?: string }) => {
          if (body.ok && body.updatedAt) {
            setSaved(body.updatedAt);
            setJobs((current) => {
              const next = current.filter((item) => item.id !== job.id);
              return [{ id: job.id, address: job.address, scenario: job.scenario, updatedAt: body.updatedAt ?? "" }, ...next];
            });
          } else if (body.message) setMessage(body.message);
        })
        .catch(() => setMessage("The checklist could not be saved."));
    }, 700);
    return () => clearTimeout(handle);
  }, [job]);

  async function findRetailer() {
    setMessage("");
    const response = await fetch("/internal/api/field-tools", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ query: lookup }),
    });
    const body = (await response.json()) as {
      ok?: boolean;
      kind?: string;
      message?: string;
      council?: { name?: string } | null;
      water?: { providers?: { name: string }[] };
      gas?: { providers?: { name: string; match?: string }[] };
    };
    if (!body.ok || body.kind !== "result") {
      setMessage(body.message || "The address did not match one council.");
      return;
    }
    const names = body.water?.providers?.map((item) => item.name) ?? [];
    const authority = authorityFromWater(names);
    const gasMatch = body.gas?.providers?.find((item) => item.match === "match" || item.match === "only");
    const distributor = gasMatch?.name === "Multinet" ? "multinet" : gasMatch?.name === "AGN" ? "agn" : gasMatch?.name === "AusNet" ? "ausnet" : "";
    setJob((current) => ({
      ...current,
      address: lookup,
      councilName: body.council?.name ?? "",
      authority: authority ?? current.authority,
      distributor,
    }));
    if (!authority) setMessage(names.length > 1 ? "This address is split between water retailers. Pick one." : "No Yarra Valley Water or South East Water match. Pick the retailer.");
  }

  async function openJob(id: string) {
    const response = await fetch(`/internal/api/field-tools/steps?id=${id}`, { headers: { accept: "application/json" } });
    const body = (await response.json()) as { ok?: boolean; job?: WaterJob; message?: string };
    if (body.ok && body.job) setJob(body.job);
    else setMessage(body.message || "That checklist was not found.");
  }

  return (
    <div className="mt-4 space-y-4">
      <p className="text-sm text-slate-600">Fees are the {feeYear} handbook figures. {feeReview} Nothing is sent to a portal from this page.</p>
      {jobs.length > 0 ? (
        <label className="block text-sm font-medium text-slate-800">
          Saved jobs
          <select className={fieldClass} value={job.id} onChange={(event) => void openJob(event.target.value)}>
            <option value={job.id}>{job.address || "This checklist"}</option>
            {jobs.filter((item) => item.id !== job.id).map((item) => (
              <option key={item.id} value={item.id}>{item.address}</option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <label htmlFor="steps-lookup" className="block text-sm font-medium text-slate-800">Address</label>
        <input id="steps-lookup" value={lookup} onChange={(event) => setLookup(event.target.value)} className={fieldClass} placeholder="1 Smith St, Bentleigh" />
        <button type="button" className="mt-3 min-h-12 w-full rounded-xl bg-brand-navy px-4 text-sm font-semibold text-white" onClick={() => void findRetailer()}>
          Use the water retailer for this address
        </button>
        <button type="button" className="mt-2 min-h-11 text-sm font-semibold text-brand-navy underline" onClick={() => setJob(emptyJob())}>
          New checklist
        </button>
      </div>
      {message ? <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">{message}</p> : null}
      <label className="block text-sm font-medium text-slate-800">
        Job address
        <input className={fieldClass} value={job.address} onChange={(event) => setJob({ ...job, address: event.target.value })} />
      </label>
      <label className="block text-sm font-medium text-slate-800">
        Authority
        <select className={fieldClass} value={job.authority} onChange={(event) => setJob({ ...job, authority: event.target.value as AuthorityId })}>
          {authorities.map((item) => (
            <option key={item.id} value={item.id}>{item.label} · {item.portal}</option>
          ))}
        </select>
      </label>
      <label className="block text-sm font-medium text-slate-800">
        Scenario
        <select className={fieldClass} value={job.scenario} onChange={(event) => setJob({ ...job, scenario: event.target.value as ScenarioId })}>
          {scenarios.map((item) => (
            <option key={item.id} value={item.id}>{item.label}</option>
          ))}
        </select>
      </label>
      {job.scenario === "gas" ? (
        <label className="block text-sm font-medium text-slate-800">
          Gas distributor
          <select className={fieldClass} value={job.distributor} onChange={(event) => setJob({ ...job, distributor: event.target.value as WaterJob["distributor"] })}>
            <option value="">Not chosen</option>
            <option value="ausnet">AusNet</option>
            <option value="multinet">Multinet</option>
            <option value="agn">Australian Gas Networks</option>
          </select>
        </label>
      ) : null}
      {gas && job.scenario === "gas" ? (
        <p className="text-sm">
          <a className="font-semibold text-brand-navy underline" href={gas.check} target="_blank" rel="noopener noreferrer">{gas.label} street check</a>
          {" · "}
          <a className="font-semibold text-brand-navy underline" href={gas.apply} target="_blank" rel="noopener noreferrer">Connection request</a>
        </p>
      ) : null}
      <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
        New gas for a home that needed a planning permit, from 1 January 2024: {unverifiedLabel}. The date is not in the water handbooks.
      </p>
      <ol className="space-y-3">
        {steps.map((step, index) => (
          <StepCard
            key={step.id}
            index={index + 1}
            step={job.scenario === "gas" && gas && step.id === "which-gas" ? { ...step, portalUrl: gas.check, portalLabel: `${gas.label} street check` } : job.scenario === "gas" && gas && step.id === "apply-gas" ? { ...step, portalUrl: gas.apply, portalLabel: `${gas.label} connection` } : step}
            ticked={job.ticks[step.id] === true}
            onToggle={(ticked) => setJob({ ...job, ticks: { ...job.ticks, [step.id]: ticked } })}
          />
        ))}
      </ol>
      <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-semibold text-brand-navy">Job record</h2>
        <label className="block text-sm font-medium">Application number<input className={fieldClass} value={job.applicationNumber} onChange={(event) => setJob({ ...job, applicationNumber: event.target.value })} /></label>
        <label className="block text-sm font-medium">PIC<input className={fieldClass} value={job.pic} onChange={(event) => setJob({ ...job, pic: event.target.value })} /></label>
        <label className="block text-sm font-medium">Approval or consent reference<input className={fieldClass} value={job.approvalRef} onChange={(event) => setJob({ ...job, approvalRef: event.target.value })} /></label>
        <label className="block text-sm font-medium">Sanitary work finished<input className={fieldClass} type="date" value={job.worksFinished} onChange={(event) => setJob({ ...job, worksFinished: event.target.value })} /></label>
        <label className="block text-sm font-medium">Notes<textarea className={fieldClass} value={job.notes} onChange={(event) => setJob({ ...job, notes: event.target.value })} /></label>
        {reminder.due ? (
          <p className={`rounded-xl px-3 py-2 text-sm ${reminder.status === "overdue" ? "bg-amber-50 text-amber-950" : "bg-slate-50 text-slate-800"}`}>
            As-constructed plan due {reminder.due}. {asConstructedBusinessDays} business days after the work, from the South East Water sewer guide. {reminder.status === "overdue" ? "That date has passed." : "Shown on this page only."}
          </p>
        ) : (
          <p className="text-sm text-slate-600">Enter the day the sanitary work finished to see the as-constructed due date. Yarra Valley Water’s 7-day figure: {unverifiedLabel}.</p>
        )}
        {saved ? <p className="text-xs text-slate-500">Saved {saved.slice(0, 16).replace("T", " ")}</p> : null}
      </div>
    </div>
  );
}

function StepCard({ step, index, ticked, onToggle }: { step: StepRule; index: number; ticked: boolean; onToggle: (ticked: boolean) => void }) {
  return (
    <li className="rounded-2xl border border-slate-200 bg-white p-4">
      <label className="flex items-start gap-3">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={ticked} onChange={(event) => onToggle(event.target.checked)} />
        <span>
          <span className="block text-base font-semibold text-brand-navy">{index}. {step.title}</span>
          <span className="mt-1 block text-sm text-slate-600">Who: {step.who}</span>
        </span>
      </label>
      <dl className="mt-3 space-y-2 text-sm">
        <div>
          <dt className="text-slate-500">Portal</dt>
          <dd>{step.portalUrl ? <a className="font-semibold text-brand-navy underline" href={step.portalUrl} target="_blank" rel="noopener noreferrer">{step.portalLabel}</a> : <span>{step.portalLabel}: {unverifiedLabel}</span>}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Documents</dt>
          <dd>{step.documents.join(", ")}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Fee</dt>
          <dd>{step.fee ?? unverifiedLabel}{step.feeSource ? <span className="mt-1 block text-xs text-slate-500">{step.feeSource}</span> : null}</dd>
        </div>
        <div>
          <dt className="text-slate-500">Timeframe</dt>
          <dd>{step.timeframe ?? unverifiedLabel}{step.timeframeSource ? <span className="mt-1 block text-xs text-slate-500">{step.timeframeSource}</span> : null}</dd>
        </div>
      </dl>
    </li>
  );
}
