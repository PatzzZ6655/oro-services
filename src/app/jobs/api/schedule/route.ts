import {workflowScheduleRuntime} from "@/lib/platform/workflow/runtime";
import {loadWorkflowOverlay,workflowSurfaceKey,applyWorkflowOverlay} from "@/lib/platform/workflow/surface-overlay";
import {jobsCookieValue} from "@/lib/jobs-app/session";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { emailBodyHtml } from "@/lib/email-signature";
import { jobMailFrom } from "@/lib/platform/job-mail/letters";
import { sendGmailMessage } from "@/lib/gmail";
import { jobsJson } from "@/lib/jobs-app/guard";
import { loadJob } from "@/lib/jobs-app/job-record";
import { hasVerifiedOpenDeparture } from "@/lib/jobs-app/open-departure";
import { loadVisitDepartedAt } from "@/lib/jobs-app/visit-departed";
import { loadJobStepMarks } from "@/lib/platform/jobs/step-marks";
import { listNoteJobs } from "@/lib/jobs-app/job-notes-store";
import { JOBS_COOKIE, readJobsSession } from "@/lib/jobs-app/session";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";
import { businessLabel, isBusiness } from "@/lib/jobs-app/types";
import { placeholderKind } from "@/lib/platform/fields";
import { namedScheduleContact } from "@/lib/jobs-app/temporary-contact";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";
import { loadJobFamily } from "@/lib/platform/jobs/job-link";
import { skipHidesTenantSms } from "@/lib/jobs-app/skip-continue";
import { advanceChase, applyBooking, applyReply, stopChase } from "@/lib/job-status/booking-apply";
import { writeOwnedJobPatch } from "@/lib/platform/cutover/owned";
import { bookingConfirmAllowed } from "@/lib/job-status/book-slot";
import { cleanVisitFor, loadStoredVisits } from "@/lib/job-status/visit-for";
import { orderScheduleJobs, scheduleHref, type BookingAction, type ScheduleJob } from "@/lib/job-status/booking-plan";
import { readChasePageToken } from "@/lib/job-status/chase";
import { openChaseQuery } from "@/lib/job-status/chase-store";
import type { Query } from "@/lib/jobs/queries";

export const maxDuration = 60;

void writeOwnedJobPatch;

async function signedJob(token: string, jobId: string): Promise<boolean> {
  const page = readChasePageToken(token, process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  return Boolean(page && page.kind === "book" && page.jobId === jobId);
}

async function allowed(jobId = "", token = ""): Promise<boolean> {
  if (jobId && token && await signedJob(token, jobId)) return true;
  const session = await readJobsSession((await cookies()).get(JOBS_COOKIE)?.value);
  if (session) return true;
  const user = await currentUser().catch(() => null);
  return Boolean(user);
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  const url = new URL(request.url);
  const jobId = (url.searchParams.get("job") ?? "").trim();
  const token = url.searchParams.get("t") ?? "";
  if (!(await allowed(jobId, token))) return jobsJson({ ok: false, message: "Sign in again." }, 401);
  const session=await readJobsSession(jobsCookieValue(request));
  let overlay:Awaited<ReturnType<typeof loadWorkflowOverlay>>;
  try{overlay=await loadWorkflowOverlay(session?.email??"");}catch{return jobsJson({ok:false,message:"Workflow status could not be verified."},503);}
  if (jobId) {
    const raw=url.searchParams.get("business")??"";
    if((isBusiness(raw)&&overlay.has(workflowSurfaceKey(raw,jobId)))||(!isBusiness(raw)&&(["emoro","emporo"] as const).some(b=>overlay.has(workflowSurfaceKey(b,jobId)))))
      return jobsJson({ok:false,message:"Open the job workspace to manage this visit."},409);
    return jobsJson(await oneJob(jobId, raw));
  }
  const listed = await listNoteJobs();
  if (listed.jobs.length === 0 && listed.message) return jobsJson({ ok: false, message: listed.message }, listed.status || 503);
  const jobs: ScheduleJob[] = applyWorkflowOverlay(listed.jobs,overlay).filter(job=>!job.operationalWorkflow).flatMap((job) => {
    if (job.business !== "emoro" && job.business !== "emporo") return [];
    return [{ id: job.jobId, business: job.business, address: job.address, tenant: job.tenant, customer: job.customer, title: job.title, status: job.status, scheduled: job.scheduled, emergency: job.emergency === true, contactParty: job.contactParty || "tenant", vacant: job.vacant === true }];
  });
  return jobsJson({ ok: true, jobs: orderScheduleJobs(jobs, url.searchParams.get("q") ?? "") });
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  const workflowRequest=request.clone();
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if(body?.mode==="workflow")return workflowScheduleRuntime()(workflowRequest);
  const jobId = typeof body?.jobId === "string" ? body.jobId.trim() : "";
  const token = typeof body?.token === "string" ? body.token : "";
  if (!(await allowed(jobId, token))) return jobsJson({ ok: false, message: "Sign in again." }, 401);
  const business = body?.business;
  const action = body?.action;
  if (!isBusiness(business) || !jobId || (action !== "book" && action !== "change" && action !== "add" && action !== "cancel" && action !== "reply" && action !== "next" && action !== "agreed")) {
    return jobsJson({ ok: false, message: "Choose a job." }, 400);
  }
  try{
    const session=await readJobsSession(jobsCookieValue(request));
    const overlay=await loadWorkflowOverlay(session?.email??"",undefined,business);
    if(overlay.has(workflowSurfaceKey(business,jobId)))return jobsJson({ok:false,message:"Use the verified workflow for this visit. Nothing sent."},409);
  }catch{return jobsJson({ok:false,message:"Workflow status could not be verified."},503);}
  const text = (value: unknown) => typeof value === "string" ? value : "";
  if (action === "next" || action === "agreed") {
    const opened = await openChaseQuery();
    if ("note" in opened) return jobsJson({ ok: false, message: opened.note }, 503);
    if (action === "agreed") {
      const saved = await stopChase({ query: opened.query, jobId, phone: text(body?.phone) });
      return jobsJson({ ok: saved.ok, message: saved.message, href: saved.ok ? scheduleHref(jobId, business) : "", mailed: false, stamp: "" }, saved.ok ? 200 : 400);
    }
    const saved = await advanceChase({ query: opened.query, jobId, business, phone: text(body?.phone), currentStatus: text(body?.currentStatus) });
    return jobsJson({ ok: saved.ok, message: saved.message, status: saved.status, mailed: false, stamp: "" }, saved.ok ? 200 : 400);
  }
  if (action === "reply") {
    const opened = await openChaseQuery();
    if ("note" in opened) return jobsJson({ ok: false, message: opened.note }, 503);
    const saved = await applyReply({ query: opened.query, jobId, business, phone: text(body?.phone), currentStatus: text(body?.currentStatus) });
    let message = saved.message;
    if (saved.ok && saved.status) {
      message = `${message} Status stays unchanged until you confirm it.`;
    }
    return jobsJson({ ok: saved.ok, message, status: saved.status, mailed: false, stamp: "" }, saved.ok ? 200 : 400);
  }
  const opened = await openChaseQuery();
  if ("note" in opened) return jobsJson({ ok: false, message: opened.note }, 503);
  const user = await currentUser().catch(() => null);
  const saved = await applyBooking({
    query: opened.query,
    jobId,
    business,
    action: action as BookingAction,
    date: text(body?.date),
    time: text(body?.time),
    visitId: text(body?.visitId),
    notify: body?.notify === true,
    visitFor: cleanVisitFor(body?.visitFor),
    neighbourEmail: text(body?.neighbourEmail),
    mentionTenant: body?.mentionTenant === true,
    phone: text(body?.phone),
    currentStatus: text(body?.currentStatus),
    address: text(body?.address),
    tenantName: text(body?.tenantName),
    tenantEmail: await liveTenantEmail(jobId, text(body?.tenantEmail)),
    pmEmail: text(body?.pmEmail),
    actor: user?.email || "booking",
    threadId: text(body?.threadId),
    sendMail: async (mail) => {
      const from = jobMailFrom(business);
      return sendGmailMessage({
        to: mail.to,
        cc: mail.cc,
        bcc: mail.bcc,
        subject: mail.subject,
        text: mail.text,
        html: emailBodyHtml(mail.text, business),
        inReplyTo: mail.threadId,
        references: mail.threadId,
        from: { name: from.fromName, address: from.alias },
      });
    },
  });
  let message = saved.message;
  if (saved.ok) {
    message = `${message} Status stays unchanged until you confirm it.`;
  }
  return jobsJson({ ok: saved.ok, message, stamp: saved.stamp, mailed: saved.mailed, status: saved.status }, saved.ok ? 200 : 400);
}

async function oneJob(jobId: string, businessRaw: string) {
  const business = isBusiness(businessRaw) ? businessRaw : await findBusiness(jobId);
  if (!business) return { ok: false, message: "That job could not be opened." };
  const loaded = await loadJob(business, jobId);
  if (!loaded.ok) return { ok: false, message: loaded.message };
  const { withJobMutes } = await import("@/lib/platform/contacts/mute-store");
  const contacts = await withJobMutes(loaded.job.jobId, loaded.job.contacts);
  const tenants = contacts.filter((contact) => contact.role === "tenant");
  const bookable = tenants.filter((contact) => placeholderKind(contact.name, contact.email) === null && contact.phone.trim() && !contact.phoneMuted);
  const namedTenant = namedScheduleContact(contacts);
  const phone = namedTenant?.phoneMuted ? "" : (namedTenant?.phone ?? "");
  const details = await loadIntroDetails(loaded.job.jobId);
  const family = await loadJobFamily(loaded.job.jobId);
  const vacant = loaded.job.vacant || family.access === "vacant" || skipHidesTenantSms({ vacant: loaded.job.vacant, status: loaded.job.status });
  const smsHref = scheduleSmsHref({
    status: loaded.job.status,
    vacant,
    tenantName: namedTenant?.name ?? "",
    tenantEmail: namedTenant?.emailMuted ? "" : (namedTenant?.email ?? ""),
    tenantPhone: phone,
    pmName: loaded.job.customer,
    pmPhone: loaded.job.pmPhone,
    brand: businessLabel(business),
    address: loaded.job.address,
    jobId: loaded.job.jobId,
    business,
    description: loaded.job.description,
    area: details.area,
    time: details.time,
    visits: details.visits,
    tenants: bookable.map((contact) => ({ name: contact.name, phone: contact.phone, email: contact.email })),
  });
  const opened = await openChaseQuery().catch(() => ({ note: "The test database is not connected." }));
  const visits = "query" in opened ? await platformVisits(opened.query, jobId, loaded.job.scheduled) : visitsFromScheduled(loaded.job.scheduled);
  return {
    ok: true,
    job: {
      id: loaded.job.jobId,
      business,
      address: loaded.job.address,
      tenant: namedTenant?.name || "",
      customer: loaded.job.customer,
      contactParty: loaded.job.contactParty || "tenant",
      tenantCount: (tenants.length > 0 ? tenants : contacts.filter((contact) => contact.role === "owner")).length,
      title: loaded.job.title,
      status: loaded.job.status,
      scheduled: visits[0] ? `${visits[0].date}${visits[0].time ? `T${visits[0].time}` : ""}` : loaded.job.scheduled,
      phone,
      email: namedTenant?.emailMuted ? "" : (namedTenant?.email ?? ""),
      pmEmail: loaded.job.pmEmail ?? "",
      threadId: loaded.job.emailThreadId ?? "",
      visits,
      smsHref,
      readOnly: !bookingConfirmAllowed(phone).allowed,
      createdAt: loaded.job.createdAt ?? "",
      native: loaded.job.native === true,
      notionPageId: loaded.job.notionPageId ?? "",
      introEmailStatus: loaded.job.introEmailStatus ?? "",
      introEmailAt: loaded.job.introEmailAt ?? "",
      emailThreadId: loaded.job.emailThreadId ?? "",
      emailMsgId: loaded.job.emailMsgId ?? "",
      departedAt: loaded.job.departedAt ?? "",
      visitDepartedAt: await loadVisitDepartedAt(business, loaded.job.jobId),
      openDeparture: await hasVerifiedOpenDeparture(loaded.job.jobId,business),
      ...(await loadJobStepMarks([loaded.job.jobId])).get(loaded.job.jobId.replace(/-/g, "")),
      completedAt: loaded.job.completedAt ?? "",
      completionEmailed: loaded.job.completionEmailed === true,
      firstBookingAt: loaded.job.firstBookingAt ?? "",
      quoteFirst: details.time === "quote" || family.jobType === "quote",
      description: loaded.job.description,
      vacant,
      neighbour: family.neighbour === true || loaded.job.contacts.some((contact) => contact.role === "neighbour"),
      hasTenantEmail: tenants.some((contact) => contact.email.includes("@") && !contact.emailMuted),
    },
  };
}

async function findBusiness(jobId: string): Promise<"emoro" | "emporo" | ""> {
  const listed = await listNoteJobs();
  const found = listed.jobs.find((job) => job.jobId.replace(/-/g, "") === jobId.replace(/-/g, ""));
  return found?.business === "emporo" || found?.business === "emoro" ? found.business : "";
}

async function liveTenantEmail(jobId: string, email: string): Promise<string> {
  const { loadContactMutes } = await import("@/lib/platform/contacts/mute-store");
  const { emailIsMuted } = await import("@/lib/platform/contacts/mute");
  const mutes = await loadContactMutes(jobId).catch(() => []);
  return emailIsMuted(email, mutes) ? "" : email;
}

function visitsFromScheduled(scheduled: string): { id: string; date: string; time: string; eventId: string }[] {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(scheduled.trim());
  if (!match) return [];
  return [{ id: "visit-1", date: match[1]!, time: match[2] ? `${match[2]}:${match[3]}` : "", eventId: "" }];
}

async function platformVisits(query: Query, jobId: string, scheduled: string) {
  try {
    const loaded = await loadStoredVisits(query, jobId);
    const visits = loaded.visits.map((visit) => ({
      id: visit.id,
      date: visit.date,
      time: visit.time,
      eventId: visit.eventId,
      audience: visit.audience,
      neighbourEmail: visit.neighbourEmail,
      mentionTenant: visit.mentionTenant,
    }));
    return visits.length > 0 ? visits : visitsFromScheduled(scheduled);
  } catch {
    return visitsFromScheduled(scheduled);
  }
}
