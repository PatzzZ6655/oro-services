"use client";

import { useEffect, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import { BookingPanel, type PanelVisit } from "@/components/jobs/booking-panel";
import { flowMeta, flowNotice, flowTitle } from "@/components/jobs/flow-style";
import { stageLine } from "@/lib/job-status/stage";
import { NextStepCard } from "@/components/jobs/next-step-card";
import { BackLink, JobsButton, Screen } from "@/components/jobs/ui";
import { introLandingNoticeKey } from "@/lib/jobs-app/intro-email";
import { jobContactLine, jobNextView, jobStepLinks, schedulePageNextView } from "@/lib/jobs-app/next-step";
import { awaitingTime, scheduleLine, type ScheduleJob } from "@/lib/job-status/booking-plan";

function readableWhen(scheduled: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/.exec(scheduled.trim());
  if (!match) return scheduled;
  return scheduleLine({ date: match[1]!, time: match[2] ?? "" }) || scheduled;
}

type LoadedJob = ScheduleJob & {
  phone: string;
  email: string;
  pmEmail: string;
  threadId: string;
  visits: PanelVisit[];
  smsHref?: string;
  readOnly: boolean;
  createdAt?: string;
  native?: boolean;
  notionPageId?: string;
  introEmailStatus?: string;
  introEmailAt?: string;
  emailThreadId?: string;
  emailMsgId?: string;
  departedAt?: string;
  visitDepartedAt?: string;
  openDeparture?: boolean;
  introSkippedAt?: string;
  smsSkippedAt?: string;
  bookSkippedAt?: string;
  departSkippedAt?: string;
  photoSkippedAt?: string;
  chaseStep?: number;
  completedAt?: string;
  completionEmailed?: boolean;
  firstBookingAt?: string;
  quoteFirst?: boolean;
  description?: string;
  vacant?: boolean;
  neighbour?: boolean;
  hasTenantEmail?: boolean;
  tenantCount?: number;
};

export function ScheduleScreen({ jobId = "", business = "", token = "", initialJobs, calendarSync = false, calendarReal = false, scheduleMail = false, realBooking = false }: { jobId?: string; business?: string; token?: string; initialJobs?: ScheduleJob[]; calendarSync?: boolean; calendarReal?: boolean; scheduleMail?: boolean; realBooking?: boolean }) {
  const [query, setQuery] = useState("");
  const [jobs, setJobs] = useState<ScheduleJob[]>(initialJobs ?? []);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [picked, setPicked] = useState<LoadedJob | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [introNotice, setIntroNotice] = useState("");

  useEffect(() => {
    if (!jobId) return;
    try {
      const raw = sessionStorage.getItem(introLandingNoticeKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as { jobId?: string; notice?: string };
      const same = (saved.jobId ?? "").replace(/-/g, "") === jobId.replace(/-/g, "");
      if (same && saved.notice) setIntroNotice(saved.notice);
    } catch {
      setIntroNotice("");
    }
  }, [jobId]);

  useEffect(() => {
    if (jobId && !dismissed) {
      void openJob(jobId, business);
      return;
    }
    if (!jobId && !initialJobs) void loadList("");
  }, [jobId, business, dismissed, initialJobs]);

  async function loadList(search: string) {
    setPending(true);
    setNote("");
    try {
      const response = await fetch(`/jobs/api/schedule?q=${encodeURIComponent(search)}`, { headers: { accept: "application/json" } });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; jobs?: ScheduleJob[] } | null;
      if (!response.ok || !body?.ok) {
        setJobs([]);
        setNote(body?.message || "The job list could not be loaded.");
        return;
      }
      setJobs(body.jobs ?? []);
      if ((body.jobs ?? []).length === 0) setNote(search ? "No job matched that search." : "No jobs need a time.");
    } catch {
      setNote("The job list could not be loaded.");
    } finally {
      setPending(false);
    }
  }

  async function openJob(id: string, company: string) {
    setPending(true);
    setNote("");
    try {
      const params = new URLSearchParams({ job: id });
      if (company) params.set("business", company);
      if (token) params.set("t", token);
      const response = await fetch(`/jobs/api/schedule?${params}`, { headers: { accept: "application/json" } });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; message?: string; job?: LoadedJob } | null;
      if (!response.ok || !body?.ok || !body.job) {
        setNote(body?.message || "That job could not be opened.");
        return;
      }
      setPicked(body.job);
    } catch {
      setNote("That job could not be opened.");
    } finally {
      setPending(false);
    }
  }

  if (picked) {
    const vacant = picked.vacant === true;
    return (
      <Screen title="Schedule" back={<button type="button" className="min-h-11 text-base font-semibold underline" onClick={() => { setDismissed(true); setPicked(null); void loadList(query); }}>Jobs</button>}>
        <header className="flex flex-col gap-1">
          <h2 className={flowTitle}>{picked.address || picked.title}</h2>
          <p className={flowMeta}>{jobContactLine({ tenant: picked.tenant, customer: picked.customer, contactParty: picked.contactParty, vacant })} · {stageLine(picked.status, { chaseStep: picked.chaseStep })}</p>
        </header>
        {introNotice ? <p role="status" className={flowNotice}>{introNotice}</p> : null}
        {note ? <p className="text-base">{note}</p> : null}
        <NextStepCard
          schedule
          jobId={picked.id}
          business={picked.business}
          onSent={() => void openJob(picked.id, picked.business)}
          onSkip={(step) => {
            void postJobs("/jobs/api/job", { action: "skipStep", business: picked.business, jobId: picked.id, step }).then(() => openJob(picked.id, picked.business)).catch(() => setNote("That step was not skipped. Nothing was sent."));
          }}
          view={schedulePageNextView(jobNextView({
            status: picked.status,
            createdAt: picked.createdAt,
            introStatus: picked.introEmailStatus,
            introAt: picked.introEmailAt,
            emailThreadId: picked.emailThreadId,
            emailMsgId: picked.emailMsgId,
            smsOpenedAt: picked.firstBookingAt,
            scheduled: picked.scheduled,
            departedAt: picked.departedAt,
            visitDepartedAt: picked.visitDepartedAt,
            openDeparture: picked.openDeparture,
            completedAt: picked.completedAt,
            completionEmailed: picked.completionEmailed,
            bookingAllowed: !picked.readOnly,
            hasTenantPhone: vacant ? Boolean(picked.smsHref) : Boolean(picked.smsHref || picked.phone),
            hasTenantEmail: picked.hasTenantEmail,
            vacant,
            contactParty: picked.contactParty,
            customer: picked.customer,
            tenant: picked.tenant,
            tenantCount: picked.tenantCount,
            neighbourInvolved: picked.neighbour === true,
            quoteFirst: picked.quoteFirst,
            introSkippedAt: picked.introSkippedAt,
            smsSkippedAt: picked.smsSkippedAt,
            bookSkippedAt: picked.bookSkippedAt,
            departSkippedAt: picked.departSkippedAt,
            photoSkippedAt: picked.photoSkippedAt,
            chaseStep: picked.chaseStep,
            quoteState: /quot|variation/i.test(picked.status) ? "none" : "",
          }, jobStepLinks({
            jobId: picked.id,
            business: picked.business,
            smsHref: picked.smsHref,
            bookingAllowed: !picked.readOnly,
            native: picked.native === true,
            notionPageId: picked.notionPageId,
          })))}
        />
        <BookingPanel
          jobId={picked.id}
          business={picked.business}
          address={picked.address}
          tenantName={picked.tenant}
          phone={picked.phone}
          tenantEmail={picked.email}
          pmEmail={picked.pmEmail}
          threadId={picked.threadId}
          status={picked.status}
          visits={picked.visits}
          token={token}
          readOnly={picked.readOnly}
          calendarSync={calendarSync}
          calendarReal={calendarReal}
          scheduleMail={scheduleMail}
          realBooking={realBooking}
          vacant={vacant}
          neighbourInvolved={picked.neighbour === true}
          onConfirmed={() => void openJob(picked.id, picked.business)}
        />
      </Screen>
    );
  }

  return (
    <Screen title="Schedule" back={<BackLink href="/jobs" />}>
      <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void loadList(query); }}>
        <label className="text-base font-semibold" htmlFor="schedule-search">Address or tenant</label>
        <input id="schedule-search" value={query} onChange={(event) => setQuery(event.target.value)} className="min-h-14 w-full rounded-2xl border border-black px-4 text-lg" />
        <JobsButton type="submit" disabled={pending}>{pending ? "Searching" : "Search"}</JobsButton>
      </form>
      {jobs.length === 0 && !note ? <JobsButton type="button" variant="outline" onClick={() => void loadList("")}>Show jobs</JobsButton> : null}
      {introNotice ? <p role="status" className={flowNotice}>{introNotice}</p> : null}
      {note ? <p className="text-base">{note}</p> : null}
      {(["waiting", "booked"] as const).map((group) => {
        const rows = jobs.filter((job) => (group === "waiting" ? awaitingTime(job) : !awaitingTime(job)));
        if (rows.length === 0) return null;
        return (
          <section key={group} className="flex flex-col gap-2">
            {group === "waiting" ? <h2 className="text-lg font-semibold">Needs a time</h2> : null}
            <ul className="flex flex-col gap-2">
              {rows.map((job) => (
                <li key={`${job.business}:${job.id}`}>
                  <button type="button" onClick={() => void openJob(job.id, job.business)} className={`w-full rounded-2xl border px-4 py-3 text-left ${job.emergency ? "border-black bg-neutral-100 text-black" : "border-black"}`}>
                    <span className="block text-lg font-semibold">{job.emergency ? "Emergency · " : ""}{job.address || job.title}</span>
                    <span className="mt-1 block text-base">{jobContactLine({ tenant: job.tenant, customer: job.customer, contactParty: job.contactParty, vacant: job.vacant })} · {job.status}{awaitingTime(job) ? " · No time booked yet" : job.scheduled ? ` · ${readableWhen(job.scheduled)}` : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </Screen>
  );
}
