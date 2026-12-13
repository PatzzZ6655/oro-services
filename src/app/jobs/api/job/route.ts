import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { contactRole, nextNeighbourProgress, type ContactRole, type NeighbourProgress } from "@/lib/jobs-app/contact-groups";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";
import { recordFirstBookingSent } from "@/lib/platform/jobs/first-booking-record";
import { createJobContact, loadJob, patchJob, updateJobContact } from "@/lib/jobs-app/job-record";
import { nativeKeyEmailEnabled, nativeNeighbourEmailEnabled } from "@/lib/platform/job-mail/letters";
import { runNativeKeyPickup, runNativeNeighbourEmail } from "@/lib/platform/job-mail/send";
import { loadVisitDepartedAt } from "@/lib/jobs-app/visit-departed";
import { loadJobFamily } from "@/lib/platform/jobs/job-link";
import { loadJobStepMarks, recordStepSkip } from "@/lib/platform/jobs/step-marks";
import type { SkippableStep } from "@/lib/jobs-app/step-skip";
import { isBusiness } from "@/lib/jobs-app/types";
import { bookingConfirmAllowed } from "@/lib/job-status/book-slot";

export const maxDuration = 30;

function roleOf(value: unknown): ContactRole {
  return contactRole(typeof value === "string" ? value : "");
}

export async function POST(request: Request) {
  await connection();
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const business = body?.business;
  const jobId = typeof body?.jobId === "string" ? body.jobId : "";
  if (!isBusiness(business) || !jobId) return jobsJson({ ok: false, message: "Choose a job." }, 400);
  const denied = await requireJobsUser(request);
  if (denied) {
    const staff = await currentUser().catch(() => null);
    if (!staff) return denied;
  }
  const action = typeof body?.action === "string" ? body.action : "load";

  if (action === "load") {
    const loaded = await loadJob(business, jobId);
    if (!loaded.ok) return jobsJson({ ok: false, message: loaded.message }, loaded.status);
    const phone = loaded.job.contacts.find((contact) => contact.role === "tenant" && contact.phone)?.phone ?? "";
    const details = await loadIntroDetails(jobId);
    const visitDepartedAt = await loadVisitDepartedAt(business, loaded.job.jobId);
    const marks = await loadJobStepMarks([loaded.job.jobId]);
    const mark = marks.get(loaded.job.jobId.replace(/-/g, ""));
    const family = await loadJobFamily(loaded.job.jobId);
    return jobsJson({
      ok: true,
      job: { ...loaded.job, visitDepartedAt, ...mark },
      family,
      bookingAllowed: bookingConfirmAllowed(phone).allowed,
      quoteFirst: details.time === "quote" || family.jobType === "quote",
      nativeKeyEmail: nativeKeyEmailEnabled(),
      nativeNeighbourEmail: nativeNeighbourEmailEnabled(),
    });
  }

  if (action === "skipStep") {
    const step = body?.step === "intro" || body?.step === "sms" || body?.step === "book" ? body.step as SkippableStep : "";
    if (!step) return jobsJson({ ok: false, message: "Choose a step." }, 400);
    const saved = await recordStepSkip({ business, jobId, step });
    if (!saved.ok) return jobsJson({ ok: false, message: saved.message, sends: false }, 502);
    return jobsJson({ ok: true, at: saved.at, status: saved.status, sends: false });
  }

  if (action === "firstBookingSent") {
    const saved = await recordFirstBookingSent({
      business,
      jobId,
      phone: typeof body?.phone === "string" ? body.phone : "",
      name: typeof body?.name === "string" ? body.name : "",
    });
    if (!saved.ok) return jobsJson({ ok: false, message: saved.message }, 502);
    return jobsJson({ ok: true, at: saved.at, status: saved.status, sends: false });
  }

  if (action === "add") {
    const created = await createJobContact(business, jobId, {
      name: typeof body?.name === "string" ? body.name : "",
      phone: typeof body?.phone === "string" ? body.phone : "",
      email: typeof body?.email === "string" ? body.email : "",
      role: roleOf(body?.role),
    }, typeof body?.address === "string" ? body.address : "");
    if (!created.ok) return jobsJson({ ok: false, message: created.message }, 400);
    return jobsJson({ ok: true, pageId: created.pageId, sync: created.sync });
  }

  if (action === "edit") {
    const updated = await updateJobContact(business, jobId, {
      pageId: typeof body?.pageId === "string" ? body.pageId : "",
      name: typeof body?.name === "string" ? body.name : "",
      phone: typeof body?.phone === "string" ? body.phone : "",
      email: typeof body?.email === "string" ? body.email : "",
      role: roleOf(body?.role),
    }, typeof body?.address === "string" ? body.address : "");
    if (!updated.ok) return jobsJson({ ok: false, message: updated.message }, 400);
    return jobsJson({ ok: true, sync: updated.sync });
  }

  if (action === "remove") {
    const pageId = typeof body?.pageId === "string" ? body.pageId : "";
    if (!(await archiveContact(pageId))) return jobsJson({ ok: false, message: "That contact could not be removed." }, 502);
    return jobsJson({ ok: true });
  }

  if (action === "neighbour") {
    const current = typeof body?.current === "string" ? body.current : "none";
    const next = nextNeighbourProgress(current === "N1 sent" || current === "Followed up" || current === "Booked" || current === "none" ? current : "none");
    if (!next) return jobsJson({ ok: false, message: "The neighbour is already booked." }, 400);
    const ok = await patchJob(jobId, {
      "Neighbour Contacted": { select: { name: next } },
      "Neighbour Contacted At": { date: { start: new Date().toISOString() } },
    });
    if (!ok) return jobsJson({ ok: false, message: "The neighbour step could not be saved." }, 502);
    return jobsJson({ ok: true, neighbour: next satisfies NeighbourProgress });
  }

  if (action === "status") {
    const next = typeof body?.status === "string" ? body.status.trim() : "";
    if (!next) return jobsJson({ ok: false, message: "There is no next status." }, 400);
    const ok = await patchJob(jobId, { Status: { select: { name: next } } });
    if (!ok) return jobsJson({ ok: false, message: "The status could not be saved." }, 502);
    return jobsJson({ ok: true });
  }

  if (action === "vacant") {
    const vacant = body?.vacant === true;
    const date = typeof body?.date === "string" ? body.date : "";
    const properties: Record<string, unknown> = { "Vacant Collect Keys": { checkbox: vacant } };
    if (date) properties["Key Pickup Date"] = { date: { start: date } };
    const ok = await patchJob(jobId, properties);
    if (!ok) return jobsJson({ ok: false, message: "The vacant flag could not be saved." }, 502);
    return jobsJson({ ok: true });
  }

  if (action === "keys") {
    const returned = body?.returned === true;
    const ok = await patchJob(jobId, {
      "Keys Returned": { checkbox: returned },
      "Keys Returned At": returned ? { date: { start: new Date().toISOString() } } : { date: null },
    });
    if (!ok) return jobsJson({ ok: false, message: "The keys could not be updated." }, 502);
    return jobsJson({ ok: true });
  }

  if (action === "keyEmail") {
    if (body?.confirm !== true) return jobsJson({ ok: false, message: "Confirm before sending. Nothing was sent." }, 400);
    if (!nativeKeyEmailEnabled()) return jobsJson({ ok: false, message: "Key pickup email is switched off. Nothing was sent." }, 403);
    const sent = await runNativeKeyPickup({
      business,
      jobId,
      pickupDate: typeof body?.pickupDate === "string" ? body.pickupDate : "",
      force: body?.force === true,
    });
    return jobsJson({ ok: sent.ok, sent: sent.sent, skipped: sent.skipped, message: sent.message }, sent.ok ? 200 : 502);
  }

  if (action === "neighbourEmail") {
    if (body?.confirm !== true) return jobsJson({ ok: false, message: "Confirm before sending. Nothing was sent." }, 400);
    if (!nativeNeighbourEmailEnabled()) return jobsJson({ ok: false, message: "Neighbour email is switched off. Nothing was sent." }, 403);
    const sent = await runNativeNeighbourEmail({
      business,
      jobId,
      contactId: typeof body?.contactId === "string" ? body.contactId : "",
      summary: typeof body?.summary === "string" ? body.summary : "",
      date: typeof body?.date === "string" ? body.date : "",
      impactLine: typeof body?.impactLine === "string" ? body.impactLine : "",
    });
    return jobsJson({ ok: sent.ok, sent: sent.sent, skipped: sent.skipped, message: sent.message }, sent.ok ? 200 : 502);
  }

  return jobsJson({ ok: false, message: "That action is not available." }, 400);
}

async function archiveContact(pageId: string): Promise<boolean> {
  if (!pageId) return false;
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return false;
  const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": "2025-09-03" },
    body: JSON.stringify({ archived: true }),
  });
  return response.ok;
}
