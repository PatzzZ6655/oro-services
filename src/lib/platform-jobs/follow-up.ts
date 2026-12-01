/** Badge only. It is not a job status, so invoice and reminder rules stay as they are. */
export const followUpStatus = "需要跟进";

export function applyFollowFlags<T extends { id: string }>(jobs: readonly T[], ids: readonly string[]): (T & { needsFollowUp: boolean })[] {
  const flagged = new Set(ids);
  return jobs.map((job) => ({ ...job, needsFollowUp: flagged.has(job.id) }));
}
