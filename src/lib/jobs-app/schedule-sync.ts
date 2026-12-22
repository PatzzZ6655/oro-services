/** First remaining visit, or blank when every visit is gone. */
export function scheduledStampFromVisits(visits: readonly { date?: string | null; time?: string | null; visit_date?: string | null; visit_time?: string | null }[]): string {
  const dated = visits.flatMap((visit) => {
    const date = (visit.date ?? visit.visit_date ?? "").trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    const time = (visit.time ?? visit.visit_time ?? "").trim();
    return [{ date, time: /^\d{2}:\d{2}$/.test(time) ? time : "" }];
  }).sort((left, right) => `${left.date}T${left.time}`.localeCompare(`${right.date}T${right.time}`));
  const first = dated[0];
  if (!first) return "";
  return first.time ? `${first.date}T${first.time}` : first.date;
}

/** Desk Scheduled and Book a time read the visit when the job row is empty or stale. */
export function deskScheduledFrom(jobScheduled: string | undefined, visitStamp: string | undefined): string {
  const visit = (visitStamp ?? "").trim();
  if (visit) return visit;
  return (jobScheduled ?? "").trim();
}

export function bookedFromSchedule(scheduled: string | undefined): boolean {
  return Boolean((scheduled ?? "").trim());
}

export function compactJobId(jobId: string): string {
  return jobId.replace(/-/g, "").trim().toLowerCase();
}
