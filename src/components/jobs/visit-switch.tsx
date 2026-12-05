"use client";

import { JobsButton, JobsLink } from "@/components/jobs/ui";

export function VisitSwitch({ onClear }: { onClear: () => void }) {
  return (
    <div className="flex flex-col gap-2">
      <JobsLink href="/jobs/depart" variant="outline">
        Not this job / Switch job
      </JobsLink>
      <JobsButton type="button" variant="outline" onClick={onClear}>
        Clear this departure
      </JobsButton>
    </div>
  );
}
