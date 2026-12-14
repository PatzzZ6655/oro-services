import { SESSION_COOKIE, readSession } from "@/lib/auth/session";
import { departJob } from "@/lib/jobs-app/webhooks";
import { departKind } from "@/lib/platform/depart/plan";
import { nativeDepartResult } from "@/lib/platform/depart/run";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { publicOrigin } from "@/lib/jobs-app/origin";
import { isSmsTestJob } from "@/lib/sms-job-statuses";
import { findDepartJob, listSmsJobs, readSmsJobPage, smsJobContacts } from "@/lib/sms-reply-jobs";
import { rememberOpenDeparture } from "@/lib/jobs-app/open-departure";
import { passesTestJobGate, testOnlyJobs } from "@/lib/platform/test-job";

export const maxDuration = 30;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
}

function sessionCookie(request: Request): string {
  const header = request.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1 || trimmed.slice(0, eq) !== SESSION_COOKIE) continue;
    try {
      return decodeURIComponent(trimmed.slice(eq + 1));
    } catch {
      return "";
    }
  }
  return "";
}

/** Same Make call as /jobs/api/depart. A test run cannot depart a real job. */
export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get("origin");
  if (origin && origin !== publicOrigin(request)) return json({ ok: false, message: "That request came from the wrong site." }, 403);
  const session = await readSession(sessionCookie(request));
  if (!session) return json({ ok: false, message: "Sign in again." }, 401);
  const body = (await request.json().catch(() => null)) as { business?: unknown; jobId?: unknown; kind?: unknown } | null;
  const requested = typeof body?.jobId === "string" ? body.jobId.trim() : "";
  if (!requested) return json({ ok: false, message: "Choose a job." }, 400);
  const hinted = isBusiness(body?.business) ? body.business : "";
  const listed = await listSmsJobs(undefined, true, true);
  if (!listed.body.ok) return json({ ok: false, message: listed.body.message }, listed.status);
  let job = findDepartJob(listed.body.jobs, requested, hinted);
  if (!job) {
    const businesses = hinted ? [hinted] : (["emoro", "emporo"] as const);
    for (const business of businesses) {
      job = await readSmsJobPage(business, requested);
      if (job) break;
    }
  }
  if (!job) return json({ ok: false, message: "That job was not found." }, 404);
  if (testOnlyJobs()) {
    const titled = isSmsTestJob(job.title) || isSmsTestJob(job.address);
    const contacts = titled ? null : await smsJobContacts(job.business, job.jobId, undefined, true, true);
    const phones = contacts && contacts.body.ok ? contacts.body.contacts.map((contact) => contact.phone) : [];
    if (!titled && !passesTestJobGate(phones)) {
      return json({ ok: false, message: "Only a TEST job can depart while the test guard is on. Nothing was sent." }, 400);
    }
  }
  const business: Business = job.business;
  const native = await nativeDepartResult(business, job.jobId, departKind(body?.kind));
  if (native) {
    await noteDeparture(business, job.jobId, job.title, native.body);
    return json(native.body, native.status);
  }
  const result = await departJob(business, job.jobId);
  await noteDeparture(business, job.jobId, job.title, result.body);
  return json(result.body, result.status);
}

async function noteDeparture(business: Business, jobId: string, title: string, body: { ok?: boolean; departedAt?: string; jobTitle?: string; address?: string }): Promise<void> {
  if (!body.ok || !body.departedAt) return;
  await rememberOpenDeparture({
    jobId,
    business,
    title: body.jobTitle || title || body.address || "Job",
    address: body.address || "",
    departedAt: body.departedAt,
  });
}
