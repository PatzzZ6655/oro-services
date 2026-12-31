"use client";

import { JobsButton, JobsLink } from "@/components/jobs/ui";

export function VisitSwitch({ onClear, onSwitch }: { onClear: () => void; onSwitch?: () => void }) {
  return (
    <div className="flex flex-col gap-2">
      {onSwitch ? <JobsButton type="button" variant="outline" onClick={onSwitch}>Not this job / Switch job</JobsButton> : <JobsLink href="/jobs/depart" variant="outline">
        Not this job / Switch job
      </JobsLink>}
      <JobsButton type="button" variant="outline" onClick={onClear}>
        Clear this departure
      </JobsButton>
    </div>
  );
}
