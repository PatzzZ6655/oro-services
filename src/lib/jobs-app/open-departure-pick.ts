import { leaveVisitForRequest, plainJobId, visitDepartedToday, type ActiveVisit } from "@/lib/jobs-app/visit";

export type OpenDeparture = ActiveVisit;

export type DepartureRow = {
  job_id: string;
  departed_at: Date | string;
  business: string | null;
  title: string | null;
  address: string | null;
  result_text: string | null;
};

function stamp(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

function noted(text: string): { business: string; title: string; address: string } {
  try {
    const parsed = JSON.parse(text) as { business?: unknown; jobTitle?: unknown; title?: unknown; address?: unknown };
    return {
      business: typeof parsed.business === "string" ? parsed.business : "",
      title: typeof parsed.jobTitle === "string" ? parsed.jobTitle : typeof parsed.title === "string" ? parsed.title : "",
      address: typeof parsed.address === "string" ? parsed.address : "",
    };
  } catch {
    return { business: "", title: "", address: "" };
  }
}

export function departureFromRow(row: DepartureRow): OpenDeparture | null {
  const extra = noted(row.result_text ?? "");
  const business = row.business === "emporo" || extra.business === "emporo" ? "emporo" : row.business === "emoro" || extra.business === "emoro" ? "emoro" : "";
  if (!business || !row.job_id) return null;
  const address = (row.address || extra.address || "").trim();
  const title = (row.title || extra.title || address || "Job").trim();
  return {
    business,
    jobId: row.job_id,
    title: title.slice(0, 200),
    address: address.slice(0, 300),
    departedAt: stamp(row.departed_at),
  };
}

/** The newest open departure for one job, or today's newest when no job is named. */
export function pickOpenDeparture(rows: readonly OpenDeparture[], input: { jobId?: string; business?: string; now?: Date } = {}): OpenDeparture | null {
  const jobId = plainJobId(input.jobId ?? "");
  const business = input.business === "emoro" || input.business === "emporo" ? input.business : "";
  const now = input.now ?? new Date();
  const matched = rows.filter((row) => {
    if (jobId && plainJobId(row.jobId) !== jobId) return false;
    if (business && row.business !== business) return false;
    if (!jobId && !visitDepartedToday(row.departedAt, now)) return false;
    return true;
  });
  if (jobId && !business && new Set(matched.map(row => row.business)).size > 1) return null;
  matched.sort((left, right) => Date.parse(right.departedAt) - Date.parse(left.departedAt));
  return matched[0] ?? null;
}

export function leaveNeedsServerVisit(visit: { jobId: string; business?: string } | null, requestedJob: string, requestedBusiness = ""): boolean {
  return !leaveVisitForRequest(visit, requestedJob, requestedBusiness);
}
