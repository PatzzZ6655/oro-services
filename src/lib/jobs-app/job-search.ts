export type SearchableJob = {
  business: string;
  jobId: string;
  title: string;
  address: string;
  tenant?: string;
  customer?: string;
};

export function filterJobSearch(jobs: readonly SearchableJob[], query: string): SearchableJob[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return jobs.filter((job) => [job.address, job.title, job.tenant ?? "", job.customer ?? ""].join(" ").toLowerCase().includes(needle));
}
