"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { useClientReady } from "@/components/jobs/client-ready";
import { KeepPage } from "@/components/jobs/keep-page";
import { SmsPicker } from "@/components/jobs/sms-picker";
import { ErrorBanner, FieldReason, Marked, redBorder } from "@/components/jobs/field-error";
import { FlowCatch } from "@/components/jobs/flow-catch";
import { ActionHint } from "@/components/jobs/action-hint";
import { catchEarlyTitle, catchUpDoLabel, catchPhotoSkipLabel } from "@/lib/job-action-hints";
import { Alert, BackLink, JobsButton, JobsLink, Screen, Spinner } from "@/components/jobs/ui";
import { mapsHref } from "@/lib/jobs-app/address";
import { parseDepartArrival, readDepartArrival, writeDepartArrival } from "@/lib/jobs-app/next-visit";
import { businessLabel, type DepartResult, type TodayJob } from "@/lib/jobs-app/types";
import { loadVisit, saveVisit } from "@/lib/jobs-app/visit";
import { FieldStepChecklist } from "@/components/jobs/field-step-checklist";

type TodayResponse = { ok: true; date: string; jobs: TodayJob[]; message?: string };

export function DepartScreen() {
  const [jobs, setJobs] = useState<TodayJob[] | null>(null);
  const [error, setError] = useState("");
  const [failedId, setFailedId] = useState("");
  const [pendingId, setPendingId] = useState("");
  const [attempt, setAttempt] = useState(0);
  const router = useRouter();
  const requestedJob = (useSearchParams().get("job") ?? "").replace(/-/g, "");
  const ready = useClientReady();
  const visit = ready ? loadVisit() : null;
  const [done, setDone] = useState<{ job: TodayJob; result: DepartResult } | null>(null);
  const [askId, setAskId] = useState("");
  const [arrivalTime, setArrivalTime] = useState("");
  const [arrivalFor, setArrivalFor] = useState("");
  if (done && arrivalFor !== done.job.jobId) {
    setArrivalFor(done.job.jobId);
    const raw = readDepartArrival();
    const saved = parseDepartArrival(raw === "\0" ? null : raw);
    setArrivalTime(saved?.jobId === done.job.jobId ? saved.time : "");
  }

  useEffect(() => {
    let cancel = false;
    postJobs<TodayResponse>("/jobs/api/today", {})
      .then((data) => {
        if (cancel) return;
        setJobs(data.jobs);
        if (data.message) setError(data.message);
      })
      .catch((reason: unknown) => {
        if (cancel) return;
        if (reason instanceof JobsClientError && reason.status === 401) {
          router.push("/jobs/login");
          return;
        }
        setError(reason instanceof JobsClientError ? reason.message : "The server did not reply. Try again.");
      });
    return () => {
      cancel = true;
    };
  }, [attempt, router]);

  useEffect(() => {
    if (!done || arrivalFor !== done.job.jobId) return;
    writeDepartArrival({ jobId: done.job.jobId, time: arrivalTime });
  }, [done, arrivalFor, arrivalTime]);

  async function depart(job: TodayJob, kind?: "repair" | "quote") {
    setPendingId(job.jobId);
    setError("");
    setFailedId("");
    try {
      const result = await postJobs<DepartResult>("/jobs/api/depart", { business: job.business, jobId: job.jobId, ...(kind ? { kind } : {}) });
      setAskId("");
      const next = {
        business: result.business,
        jobId: job.jobId,
        title: result.jobTitle || job.title,
        address: result.address || job.address,
        departedAt: result.departedAt,
      };
      saveVisit(next);
      setDone({ job, result });
    } catch (reason) {
      if (reason instanceof JobsClientError && reason.status === 401) {
        router.push("/jobs/login");
        return;
      }
      if (reason instanceof JobsClientError && reason.code === "need_depart_kind") {
        setAskId(`${job.business}:${job.jobId}`);
        setFailedId("");
        setError("");
        return;
      }
      setAskId("");
      setFailedId(job.jobId);
      setError(reason instanceof JobsClientError ? reason.message : "The server did not reply. Try again.");
    } finally {
      setPendingId("");
    }
  }

  if (done) {
    const address = done.result.address || done.job.address;
    const title = done.result.jobTitle || done.job.title;
    return (
      <KeepPage>
      <Screen title="Depart" back={<BackLink href="/jobs" />}>
        <div>
          <p className="text-sm">{done.result.brand || businessLabel(done.result.business)}</p>
          <h2 className="mt-1 text-2xl font-semibold">{title}</h2>
          <p className="mt-2 text-lg">{address}</p>
          {done.result.visit ? <p className="mt-2 text-base">Visit {done.result.visit}</p> : null}
        </div>
        <SmsPicker
          jobId={done.job.jobId}
          contacts={done.result.contacts}
          topSms={done.result.sms}
          address={address}
          jobTitle={title}
          allowManual={done.result.contacts.length === 0}
          arrival={{
            brand: done.result.brand || businessLabel(done.result.business),
            address,
            visit: done.result.visit,
            time: arrivalTime,
            onTime: setArrivalTime,
          }}
        />
        {done.result.sms ? null : <Alert>The server did not return a message. Navigation still works.</Alert>}
        <FieldStepChecklist business={done.job.business} jobId={done.job.jobId} stepKey="depart_sms" status={done.job.status} />
        <JobsLink href={`/sms?job=${encodeURIComponent(done.job.jobId)}&business=${encodeURIComponent(done.job.business)}`} variant="outline">
          SMS for this job
        </JobsLink>
        {address ? (
          <JobsLink href={mapsHref(address)} variant="outline">
            Google Maps
          </JobsLink>
        ) : null}
        <JobsButton type="button" variant="text" onClick={() => setDone(null)}>
          Choose another job
        </JobsButton>
      </Screen>
      </KeepPage>
    );
  }

  return (
    <KeepPage>
    <Screen title="Depart" back={<BackLink href="/jobs" />}>
      {visit ? <p className="text-base">A visit is still open: {visit.title}. Departing again will switch to this job.</p> : null}
      {jobs?.some((job) => job.jobId.replace(/-/g, "") === requestedJob && /^new work order$/i.test(job.status)) ? (
        <FlowCatch
          title={catchEarlyTitle}
          primary={catchUpDoLabel}
          primaryHint="catchStepDo"
          secondary={catchPhotoSkipLabel}
          secondaryHint="catchStepSkip"
          onPrimary={() => router.push(`/jobs/job/${requestedJob}/intro?business=${jobs.find((job) => job.jobId.replace(/-/g, "") === requestedJob)?.business ?? "emoro"}`)}
          onSecondary={() => {
            const job = jobs.find((item) => item.jobId.replace(/-/g, "") === requestedJob);
            if (!job) return;
            void postJobs("/jobs/api/leave/open", { action: "skip-step", step: "intro", jobId: job.jobId, business: job.business });
          }}
        />
      ) : null}
      {error && !failedId ? <ErrorBanner message={error} /> : null}
      {jobs === null && !error ? <Spinner label="Loading today's jobs" /> : null}
      {jobs && jobs.length === 0 ? <p className="text-lg">No jobs scheduled today</p> : null}
      <div className="flex flex-col gap-3">
        {(jobs ? [...jobs].sort((left, right) => Number(right.jobId.replace(/-/g, "") === requestedJob) - Number(left.jobId.replace(/-/g, "") === requestedJob)) : jobs)?.map((job) => {
          const failed = failedId === job.jobId;
          const asking = askId === `${job.business}:${job.jobId}`;
          const fromCalendar = requestedJob !== "" && job.jobId.replace(/-/g, "") === requestedJob;
          return (
            <Marked key={`${job.business}:${job.jobId}`} active={failed} className="flex flex-col gap-2">
              <button
                type="button"
                disabled={pendingId !== ""}
                onClick={() => depart(job)}
                className={redBorder("w-full rounded-2xl border border-black px-4 py-4 text-left disabled:opacity-50", failed)}
              >
                <span className="block text-sm">{businessLabel(job.business)}{fromCalendar ? " · Calendar job" : ""}</span>
                <span className="mt-1 block text-lg font-semibold">{job.title}</span>
                <span className="mt-1 block text-base">{job.address}</span>
                {pendingId === job.jobId ? <span className="mt-2 block text-sm">Recording departure</span> : null}
              </button>
              <ActionHint id="depart" />
              {asking ? (
                <div className="flex flex-col gap-2" role="group" aria-label="Choose one">
                  <p className="text-base">Choose one. Nothing is recorded until you do.</p>
                  <button type="button" disabled={pendingId !== ""} onClick={() => depart(job, "repair")} className="min-h-11 rounded-2xl border border-black px-4 text-left text-base font-semibold disabled:opacity-50">
                    维修 Repair
                  </button>
                  <ActionHint id="departRepair" />
                  <button type="button" disabled={pendingId !== ""} onClick={() => depart(job, "quote")} className="min-h-11 rounded-2xl border border-black px-4 text-left text-base font-semibold disabled:opacity-50">
                    看现场报价 Inspect & quote
                  </button>
                  <ActionHint id="departQuote" />
                </div>
              ) : null}
              {failed ? <FieldReason message={error} /> : null}
            </Marked>
          );
        })}
      </div>
      {error && jobs === null ? (
        <JobsButton
          type="button"
          variant="outline"
          onClick={() => {
            setError("");
            setJobs(null);
            setAttempt((value) => value + 1);
          }}
        >
          Try again
        </JobsButton>
      ) : null}
    </Screen>
    </KeepPage>
  );
}
