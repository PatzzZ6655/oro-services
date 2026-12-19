import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { cleanJobDetails, quoteFirstChosen, type JobDetails } from "@/lib/jobs-app/job-details";
import { loadJob, patchJob } from "@/lib/jobs-app/job-record";
import { sendIntroEmail } from "@/lib/jobs-app/webhooks";
import { saveIntroDetails } from "@/lib/platform/jobs/intro-details";
import { isBusiness } from "@/lib/jobs-app/types";
import { nativeIntroAllowed, nativeIntroEnabled } from "@/lib/platform/intro/plan";
import { sendNativeIntro } from "@/lib/platform/intro/send";

export const maxDuration = 60;

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const action = input.action === "skip" ? "skip" : input.action === "send" || input.action === "resend" ? "send" : "";
  const business = input.business;
  const tenants = Array.isArray(input.tenants)
    ? input.tenants
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const row = item as Record<string, unknown>;
          return {
            name: typeof row.name === "string" ? row.name : "",
            email: typeof row.email === "string" ? row.email : "",
          };
        })
        .filter((row): row is { name: string; email: string } => row !== null)
    : [];
  if (!action || !isBusiness(business)) {
    return jobsJson({ ok: false, error: "bad_request", message: "Choose send or skip." }, 400);
  }
  const jobId = typeof input.jobId === "string" ? input.jobId : "";
  const details = readIntroDetails(input.details);
  await saveIntroDetails(jobId, details);
  if (quoteFirstChosen(details)) await placeOnQuotingPath(business, jobId);
  const loaded = await loadJob(business, jobId).catch(() => null);
  const phones = loaded && loaded.ok ? loaded.job.contacts.map((contact) => contact.phone) : [];
  const { loadContactMutes } = await import("@/lib/platform/contacts/mute-store");
  const { skipMutedTenants } = await import("@/lib/platform/contacts/mute");
  const { loadIntroBounce } = await import("@/lib/platform/intro/bounce-store");
  const mutes = await loadContactMutes(jobId).catch(() => []);
  const liveTenants = skipMutedTenants(tenants, mutes);
  const bounce = action === "send" ? await loadIntroBounce(jobId).catch(() => null) : null;
  if (nativeIntroEnabled() && nativeIntroAllowed(phones)) {
    const result = await sendNativeIntro({
      phones,
      action,
      business,
      jobId,
      address: typeof input.address === "string" ? input.address : "",
      pmAgency: typeof input.pmAgency === "string" ? input.pmAgency : "",
      desc: typeof input.desc === "string" ? input.desc : "",
      subject: typeof input.subject === "string" ? input.subject : "",
      body: typeof input.body === "string" ? input.body : "",
      tenants: liveTenants,
      resend: Boolean(bounce) || input.action === "resend",
    });
    return jobsJson(result.body, result.status);
  }
  const result = await sendIntroEmail({
    jobId: typeof input.jobId === "string" ? input.jobId : "",
    business,
    desc: typeof input.desc === "string" ? input.desc : "",
    address: typeof input.address === "string" ? input.address : "",
    pmAgency: typeof input.pmAgency === "string" ? input.pmAgency : "",
    tenants: liveTenants,
    action,
    ccPm: input.ccPm === true || input.ccPm === "1" || input.ccPm === 1,
    pmEmail: typeof input.pmEmail === "string" ? input.pmEmail : "",
    subject: typeof input.subject === "string" ? input.subject : "",
    body: typeof input.body === "string" ? input.body : "",
  });
  return jobsJson(result.body, result.status);
}

async function placeOnQuotingPath(business: "emoro" | "emporo", jobId: string): Promise<void> {
  const loaded = await loadJob(business, jobId).catch(() => null);
  if (!loaded?.ok) return;
  const name = loaded.job.status.trim();
  if (name && name !== "New Work Order" && name !== "Draft") return;
  await patchJob(jobId, { Status: { select: { name: "Quoting" } } }).catch(() => false);
}

function readIntroDetails(value: unknown): JobDetails {
  if (!value || typeof value !== "object") return cleanJobDetails(null);
  const row = value as Record<string, unknown>;
  return cleanJobDetails({
    area: typeof row.area === "string" ? row.area : "",
    time: typeof row.time === "string" ? row.time : "",
    visits: typeof row.visits === "string" ? row.visits : "",
  });
}
