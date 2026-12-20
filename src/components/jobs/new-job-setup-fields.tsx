"use client";

import { useState } from "react";
import { ActionHint } from "@/components/jobs/action-hint";
import { postJobs } from "@/components/jobs/api";
import type { AccessChoice, JobTypeChoice, LinkChoice } from "@/lib/jobs-app/new-job-setup";

const chip = (on: boolean) =>
  `choice-btn min-h-11 rounded-full border px-4 text-base font-semibold ${on ? "choice-on border-black bg-black text-white" : "border-black bg-white text-black"}`;

export type ParentPick = { jobId: string; title: string; address: string; stage: string };

export function NewJobSetupFields(props: {
  business: "emoro" | "emporo" | null;
  address: string;
  jobType: JobTypeChoice | "";
  link: LinkChoice;
  parentJobId: string;
  access: AccessChoice;
  neighbour: boolean;
  sendIntro: boolean;
  sendFirstSms: boolean;
  onJobType: (value: JobTypeChoice) => void;
  onLink: (value: LinkChoice) => void;
  onParent: (job: ParentPick) => void;
  onAccess: (value: AccessChoice) => void;
  onNeighbour: (value: boolean) => void;
  onSendIntro: (value: boolean) => void;
  onSendFirstSms: (value: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<ParentPick[]>([]);
  const [note, setNote] = useState("");
  const child = props.link === "combine";

  async function search() {
    if (!props.business) {
      setNote("Choose Emoro or Emporo first.");
      return;
    }
    setNote("");
    try {
      const result = await postJobs<{ jobs: ParentPick[] }>("/jobs/api/new/parents", {
        business: props.business,
        address: props.address,
        query,
      });
      setFound(result.jobs);
      if (result.jobs.length === 0) setNote("No open job matched.");
    } catch {
      setNote("The job list could not be loaded.");
    }
  }

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-black p-4">
      <div className="flex flex-col gap-2">
        <p className="text-base font-semibold">Job type</p>
        <div className="flex flex-wrap gap-2">
          {([["quote", "Quote first", "jobTypeQuote"], ["direct", "Direct", "jobTypeDirect"]] as const).map(([id, label, hint]) => (
            <span key={id} className="flex flex-col gap-1">
              <button type="button" className={chip(props.jobType === id)} onClick={() => props.onJobType(id)}>{label}</button>
              <ActionHint id={hint} />
            </span>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-base font-semibold">Link</p>
        <div className="flex flex-wrap gap-2">
          <span className="flex flex-col gap-1">
            <button type="button" className={chip(props.link === "new")} onClick={() => props.onLink("new")}>New job</button>
            <ActionHint id="linkNew" />
          </span>
          <span className="flex flex-col gap-1">
            <button type="button" className={chip(props.link === "combine")} onClick={() => props.onLink("combine")}>Combine to other order</button>
            <ActionHint id="linkCombine" />
          </span>
        </div>
        {child ? (
          <div className="flex flex-col gap-2">
            <div className="flex gap-2">
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Address or title" className="min-h-11 flex-1 rounded-xl border border-black px-3" />
              <button type="button" className="min-h-11 rounded-xl border border-black px-3 font-semibold" onClick={() => void search()}>Find</button>
            </div>
            {note ? <p className="text-sm">{note}</p> : null}
            <ul className="flex flex-col gap-2">
              {found.map((job) => (
                <li key={job.jobId}>
                  <button type="button" className={chip(props.parentJobId === job.jobId)} onClick={() => props.onParent(job)}>
                    {job.address || job.title} · {job.stage || job.title}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-base font-semibold">Access</p>
        <div className="flex flex-wrap gap-2">
          {([["tenant", "Tenant", "accessTenant"], ["vacant", "Vacant collect key", "accessVacant"], ["landlord", "Owner direct", "accessLandlord"]] as const).map(([id, label, hint]) => (
            <span key={id} className="flex flex-col gap-1">
              <button type="button" className={chip(props.access === id)} onClick={() => props.onAccess(id)}>{label}</button>
              <ActionHint id={hint} />
            </span>
          ))}
        </div>
        <label className="flex min-h-11 items-center gap-2 text-base">
          <input type="checkbox" checked={props.neighbour} onChange={(event) => props.onNeighbour(event.target.checked)} />
          Neighbour involved
        </label>
        <ActionHint id="neighbourTick" />
      </div>
      {child ? (
        <div className="flex flex-col gap-2">
          <label className="flex min-h-11 items-center gap-2 text-base">
            <input type="checkbox" checked={props.sendIntro} onChange={(event) => props.onSendIntro(event.target.checked)} />
            Send the intro email
          </label>
          <ActionHint id="childIntro" />
          <label className="flex min-h-11 items-center gap-2 text-base">
            <input type="checkbox" checked={props.sendFirstSms} onChange={(event) => props.onSendFirstSms(event.target.checked)} />
            Send the first booking text
          </label>
          <ActionHint id="childSms" />
        </div>
      ) : null}
    </div>
  );
}
