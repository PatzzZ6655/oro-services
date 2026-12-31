/** Presentation only. Never delete a job or infer that an ambiguous record is a test.
 * A street named Test Street is not by itself a test marker. */
export type DailyQueueFacts = {
  title?: string;
  address?: string;
  status?: string;
  customer?: string;
};

export function dailyQueueScope(job: DailyQueueFacts): "work" | "review" | "test" {
  const title = (job.title ?? "").trim();
  if (/^test(?:_|:|-|$)/i.test(title) || /^test\s+(?:fixture|synthetic|ignore)\b/i.test(title) ||
      /^test$/i.test((job.customer ?? "").trim())) return "test";
  if (!(job.address ?? "").trim() || !(job.status ?? "").trim()) return "review";
  return "work";
}

/** Closed or cancelled records remain searchable but don't require daily cleanup. */
export function dailyRecordNeedsReview(job: DailyQueueFacts): boolean {
  return dailyQueueScope(job) === "review" &&
    !/^(cancelled|complete|combined|refund|bad debt|draft|mark as job finish)$/i.test((job.status ?? "").trim());
}
