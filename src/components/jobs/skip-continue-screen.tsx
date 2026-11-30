import { BackLink, JobsButton, JobsLink, Screen } from "@/components/jobs/ui";

/** Shown after the existing skip call. It does not send, and it does not write the job. */
export function SkipContinueScreen({
  message,
  smsHref,
  jobHref,
  hideTenantSms,
  onDone,
}: {
  message: string;
  smsHref: string;
  jobHref: string;
  hideTenantSms: boolean;
  onDone: () => void;
}) {
  return (
    <Screen title="Intro email" back={<BackLink href="/jobs" />}>
      <p className="text-lg font-semibold">{message}</p>
      {hideTenantSms ? (
        <p className="text-base">This job uses keys, so there is no tenant text.</p>
      ) : (
        <JobsLink href={smsHref}>Send first-contact SMS</JobsLink>
      )}
      {jobHref ? (
        <JobsLink href={jobHref} variant="outline">
          Open this job
        </JobsLink>
      ) : null}
      <JobsButton type="button" variant="outline" onClick={onDone}>
        Done
      </JobsButton>
    </Screen>
  );
}
