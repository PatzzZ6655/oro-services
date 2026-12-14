import { firstName } from "@/lib/jobs-app/contact-groups";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { plainJobId } from "@/lib/jobs-app/visit";

export function leaveJobHeading(input: { address: string; title?: string; tenant: string; business: Business | "" }): { address: string; detail: string } {
  const address = input.address.trim() || (input.title ?? "").trim();
  const who = firstName(input.tenant);
  const brand = input.business === "emoro" || input.business === "emporo" ? businessLabel(input.business) : "";
  return { address, detail: [who, brand].filter(Boolean).join(" · ") };
}

export type LeaveChoice = {
  business: Business;
  jobId: string;
  title: string;
  address: string;
  tenant: string;
  status: string;
  scheduled: string;
};

function dayOf(value: string): string {
  const text = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : "";
}

function inProgress(status: string): boolean {
  const name = status.trim();
  return name === "In Progress" || name.startsWith("In Progress ");
}

/** Today's calendar jobs, plus In Progress jobs, one row per job. */
export function leaveJobChoices(input: { today: string; calendar: readonly LeaveChoice[]; jobs: readonly LeaveChoice[] }): LeaveChoice[] {
  const byId = new Map<string, LeaveChoice>();
  const add = (job: LeaveChoice) => {
    const id = plainJobId(job.jobId);
    if (!id) return;
    const current = byId.get(id);
    if (!current) {
      byId.set(id, { ...job });
      return;
    }
    byId.set(id, {
      ...current,
      title: current.title || job.title,
      address: current.address || job.address,
      tenant: current.tenant || job.tenant,
      status: current.status || job.status,
      scheduled: current.scheduled || job.scheduled,
    });
  };
  for (const job of input.calendar) add(job);
  for (const job of input.jobs) {
    if (dayOf(job.scheduled) === input.today || inProgress(job.status)) add(job);
  }
  return [...byId.values()];
}
