"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { IntroEmailForm } from "@/components/jobs/intro-email-form";
import { Alert, BackLink, Screen, Spinner } from "@/components/jobs/ui";
import {
  introCcPayload,
  introDraftIssue,
  introEmailAddress,
  introLandingNotice,
  introLandingNoticeKey,
  introStatusText,
  introTemplateText,
  type IntroTemplate,
  type IntroTenant,
} from "@/lib/jobs-app/intro-email";
import { emptyJobDetails, type JobDetails } from "@/lib/jobs-app/job-details";
import type { JobRecord } from "@/lib/jobs-app/job-record";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { bouncedStepLabel } from "@/lib/intro-chip";
import { usableContactEmail } from "@/lib/jobs-app/contact-review";

export function IntroRetryScreen({ id, business }: { id: string; business: Business }) {
  const router = useRouter();
  const [job, setJob] = useState<JobRecord | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"send" | "skip" | null>(null);
  const [template, setTemplate] = useState<IntroTemplate>("default");
  const [details, setDetails] = useState<JobDetails>(emptyJobDetails);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [picked, setPicked] = useState<boolean[]>([]);
  const [extra, setExtra] = useState("");
  const [ccPm, setCcPm] = useState(false);
  const [issue, setIssue] = useState<ReturnType<typeof introDraftIssue>>(null);
  const [replaceAsk, setReplaceAsk] = useState<IntroTemplate | null>(null);

  useEffect(() => {
    let cancel = false;
    postJobs<{ job: JobRecord }>("/jobs/api/job", { action: "load", business, jobId: id })
      .then((data) => {
        if (cancel) return;
        setJob(data.job);
        const people = introPeople(data.job);
        const preview = introPreview(data.job, business, people);
        const named = people.find((row) => row.name.trim())?.name ?? "";
        const generated = introTemplateText(template, preview, named, data.job.scheduled, details);
        setSubject(generated.subject);
        setBody(generated.body);
        setPicked(people.map((row, index) => Boolean(introEmailAddress(row.email)) && data.job.contacts.filter((contact) => contact.role === "tenant")[index]?.emailMuted !== true));
      })
      .catch((reason: unknown) => {
        if (!cancel) setError(reason instanceof JobsClientError ? reason.message : "That job could not be opened.");
      });
    return () => {
      cancel = true;
    };
  }, [business, id]);

  if (!job) {
    return (
      <Screen title="Intro email" back={<BackLink href={`/jobs/job/${id}?business=${business}`} />}>
        {error ? <Alert>{error}</Alert> : <Spinner label="Opening" />}
      </Screen>
    );
  }

  const people = introPeople(job);
  const preview = introPreview(job, business, people);
  const named = people.find((row) => row.name.trim())?.name ?? "";
  const pmInbox = job.pmEmail.trim();
  const canCcPm = pmInbox.includes("@") && !/\s/.test(pmInbox);
  const bounced = Boolean(job.introBouncedAt) || (job.introEmailStatus ?? "").trim().toLowerCase() === "bounced";
  const already = !bounced && introAlready(job.introEmailStatus, job.emailThreadId);

  function paint(nextTemplate: IntroTemplate, nextDetails: JobDetails) {
    const generated = introTemplateText(nextTemplate, preview, named, job?.scheduled ?? "", nextDetails);
    setSubject(generated.subject);
    setBody(generated.body);
  }

  async function finish(action: "send" | "skip") {
    if (busy) return;
    const chosen = people.filter((_, index) => picked[index] !== false);
    if (action === "send") {
      const problem = introDraftIssue({ subject, body, checked: chosen, extra });
      if (problem) {
        setIssue(problem);
        return;
      }
    }
    setBusy(action);
    setError("");
    const extraEmail = introEmailAddress(extra);
    const recipients = extraEmail ? [...chosen, { name: "", email: extraEmail }] : chosen;
    try {
      const outcome = await postJobs<{ status: string; message: string }>("/jobs/api/new/intro", {
        action: bounced && action === "send" ? "resend" : action,
        jobId: job?.jobId || id,
        business,
        desc: withoutScreenshotNote(job?.description ?? ""),
        address: job?.address ?? "",
        pmAgency: job?.customer ?? "",
        tenants: action === "send" ? recipients : people,
        ...introCcPayload(ccPm, job?.pmEmail ?? ""),
        ...(action === "send" ? { subject, body } : {}),
        details,
      });
      const notice = introLandingNotice(outcome.status, outcome.message);
      if (notice) sessionStorage.setItem(introLandingNoticeKey, JSON.stringify({ jobId: id, notice }));
      router.push(`/jobs/schedule?job=${encodeURIComponent(id)}&business=${business}`);
    } catch (reason) {
      setError(reason instanceof JobsClientError ? reason.message : "The intro email was not sent.");
      setBusy(null);
    }
  }

  return (
    <Screen title="Intro email" back={<BackLink href={`/jobs/job/${id}?business=${business}`} />}>
      {bounced ? <Alert>{bouncedStepLabel()}. Update the tenant email, then resend the intro.</Alert> : null}
      {already ? <Alert>{introStatusText(job.introEmailStatus || "alreadySent", "This intro was already sent or queued.")}</Alert> : null}
      {error ? <Alert>{error}</Alert> : null}
      <IntroEmailForm
        subject={subject}
        body={body}
        business={business}
        people={people}
        picked={picked}
        extra={extra}
        issue={issue}
        busy={busy}
        canCcPm={canCcPm}
        ccPm={ccPm}
        pmInbox={pmInbox}
        onSubject={setSubject}
        onBody={setBody}
        onPicked={(index, on) => setPicked((current) => current.map((value, item) => (item === index ? on : value)))}
        onExtra={setExtra}
        onCc={setCcPm}
        onReset={() => paint(template, details)}
        onSend={() => void finish("send")}
        onSkip={() => void finish("skip")}
        template={template}
        details={details}
        onDetails={(next) => {
          setDetails(next);
          paint(template, next);
        }}
        onTemplate={(next) => {
          if (next === template) return;
          if (subject || body) setReplaceAsk(next);
          else {
            setTemplate(next);
            paint(next, details);
          }
        }}
        replaceAsk={replaceAsk !== null}
        onReplace={() => {
          if (!replaceAsk) return;
          setTemplate(replaceAsk);
          paint(replaceAsk, details);
          setReplaceAsk(null);
        }}
        onKeep={() => setReplaceAsk(null)}
        jobId={id}
        phone={people.find((row) => row.name)?.name ? job.contacts.find((row) => row.phone)?.phone ?? "" : ""}
        tenantName={named}
        jobAddress={job.address}
      />
    </Screen>
  );
}

function introPeople(job: JobRecord): IntroTenant[] {
  return job.contacts
    .filter((contact) => contact.role === "tenant")
    .map((contact) => ({ name: contact.name, email: usableContactEmail(contact) ? contact.email : "" }));
}

function introPreview(job: JobRecord, business: Business, people: IntroTenant[]) {
  return {
    business,
    brand: businessLabel(business),
    address: job.address,
    pmAgency: job.customer,
    desc: withoutScreenshotNote(job.description),
    tenants: people,
  };
}

function introAlready(status: string | undefined, threadId: string | undefined): boolean {
  const name = (status ?? "").trim().toLowerCase().replace(/\s+/g, "");
  return name === "sent" || name === "queued" || name === "alreadysent" || Boolean((threadId ?? "").trim());
}
