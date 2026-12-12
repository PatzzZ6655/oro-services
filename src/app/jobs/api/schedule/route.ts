import { cookies } from "next/headers";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { emailBodyHtml } from "@/lib/email-signature";
import { sendGmailMessage } from "@/lib/gmail";
import { jobsJson } from "@/lib/jobs-app/guard";
import { loadJob } from "@/lib/jobs-app/job-record";
import { loadVisitDepartedAt } from "@/lib/jobs-app/visit-departed";
import { loadJobStepMarks } from "@/lib/platform/jobs/step-marks";
import { listNoteJobs } from "@/lib/jobs-app/job-notes-store";
import { JOBS_COOKIE, readJobsSession } from "@/lib/jobs-app/session";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";
import { businessLabel, isBusiness } from "@/lib/jobs-app/types";
import { placeholderKind } from "@/lib/platform/fields";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";
import { advanceChase, applyBooking, applyReply, stopChase } from "@/lib/job-status/booking-apply";
import { bookingConfirmAllowed } from "@/lib/job-status/book-slot";
import { cleanVisitFor, ensureVisitForColumns } from "@/lib/job-status/visit-for";
import { notionStatusBody, planStatusEdit } from "@/lib/job-status/edit";
import { orderScheduleJobs, scheduleHref, type BookingAction, type ScheduleJob } from "@/lib/job-status/booking-plan";
import { readChasePageToken } from "@/lib/job-status/chase";
import { openChaseQuery } from "@/lib/job-status/chase-store";
import type { Query } from "@/lib/jobs/queries";

export const maxDuration = 60;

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
  if (jobId) return jobsJson(await oneJob(jobId, url.searchParams.get("business") ?? ""));
  const listed = await listNoteJobs();
  if (listed.jobs.length === 0 && listed.message) return jobsJson({ ok: false, message: listed.message }, listed.status || 503);
  const jobs: ScheduleJob[] = listed.jobs.flatMap((job) => {
    if (job.business !== "emoro" && job.business !== "emporo") return [];
    return [{ id: job.jobId, business: job.business, address: job.address, tenant: job.tenant, title: job.title, status: job.status, scheduled: job.scheduled, emergency: job.emergency === true, contactParty: job.contactParty || "tenant" }];
  });
  return jobsJson({ ok: true, jobs: orderScheduleJobs(jobs, url.searchParams.get("q") ?? "") });
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const jobId = typeof body?.jobId === "string" ? body.jobId.trim() : "";
  const token = typeof body?.token === "string" ? body.token : "";
  if (!(await allowed(jobId, token))) return jobsJson({ ok: false, message: "Sign in again." }, 401);
  const business = body?.business;
  const action = body?.action;
  if (!isBusiness(business) || !jobId || (action !== "book" && action !== "change" && action !== "add" && action !== "cancel" && action !== "reply" && action !== "next" && action !== "agreed")) {
    return jobsJson({ ok: false, message: "Choose a job." }, 400);
  }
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
      const planned = planStatusEdit({ business, jobId, from: "", to: saved.status, phone: text(body?.phone) });
      if (planned.ok) {
        const notion = await writeNotionStatus(planned.pageId, notionStatusBody(planned.label));
        message = notion.ok ? `${message} Notion status: ${planned.label}.` : `${message} Notion was not changed.`;
      }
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
    tenantEmail: text(body?.tenantEmail),
    pmEmail: text(body?.pmEmail),
    actor: user?.email || "booking",
    threadId: text(body?.threadId),
    sendMail: async (mail) => sendGmailMessage({
      to: mail.to,
      cc: mail.cc,
      subject: mail.subject,
      text: mail.text,
      html: emailBodyHtml(mail.text, business),
      inReplyTo: mail.threadId,
      references: mail.threadId,
    }),
  });
  let message = saved.message;
  if (saved.ok && saved.status) {
    const planned = planStatusEdit({ business, jobId, from: "", to: saved.status, phone: text(body?.phone) });
    if (planned.ok) {
      const notion = await writeNotionStatus(planned.pageId, notionStatusBody(planned.label));
      message = notion.ok ? `${message} Notion status: ${planned.label}.` : `${message} Notion was not changed.`;
    }
  }
  return jobsJson({ ok: saved.ok, message, stamp: saved.stamp, mailed: saved.mailed, status: saved.status }, saved.ok ? 200 : 400);
}

async function writeNotionStatus(pageId: string, body: ReturnType<typeof notionStatusBody>): Promise<{ ok: boolean }> {
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return { ok: false };
  try {
    const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": "2025-09-03" },
      body: JSON.stringify(body),
      cache: "no-store",
      redirect: "manual",
    });
    return { ok: response.ok };
  } catch {
    return { ok: false };
  }
}

async function oneJob(jobId: string, businessRaw: string) {
  const business = isBusiness(businessRaw) ? businessRaw : await findBusiness(jobId);
  if (!business) return { ok: false, message: "That job could not be opened." };
  const loaded = await loadJob(business, jobId);
  if (!loaded.ok) return { ok: false, message: loaded.message };
  const tenants = loaded.job.contacts.filter((contact) => contact.role === "tenant");
  const bookable = tenants.filter((contact) => placeholderKind(contact.name, contact.email) === null && contact.phone.trim());
  const namedTenant = bookable[0] ?? tenants[0] ?? loaded.job.contacts[0];
  const phone = namedTenant?.phone ?? "";
  const details = await loadIntroDetails(loaded.job.jobId);
  const smsHref = scheduleSmsHref({
    status: loaded.job.status,
    vacant: loaded.job.vacant,
    tenantName: namedTenant?.name ?? "",
    tenantEmail: namedTenant?.email ?? "",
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
      tenant: namedTenant?.name || loaded.job.customer,
      title: loaded.job.title,
      status: loaded.job.status,
      scheduled: visits[0] ? `${visits[0].date}${visits[0].time ? `T${visits[0].time}` : ""}` : loaded.job.scheduled,
      phone,
      email: namedTenant?.email ?? "",
      pmEmail: "",
      threadId: "",
      visits,
      smsHref,
      readOnly: !bookingConfirmAllowed(phone).allowed,
      createdAt: loaded.job.createdAt ?? "",
      introEmailStatus: loaded.job.introEmailStatus ?? "",
      introEmailAt: loaded.job.introEmailAt ?? "",
      emailThreadId: loaded.job.emailThreadId ?? "",
      emailMsgId: loaded.job.emailMsgId ?? "",
      departedAt: loaded.job.departedAt ?? "",
      visitDepartedAt: await loadVisitDepartedAt(business, loaded.job.jobId),
      ...(await loadJobStepMarks([loaded.job.jobId])).get(loaded.job.jobId.replace(/-/g, "")),
      completedAt: loaded.job.completedAt ?? "",
      completionEmailed: loaded.job.completionEmailed === true,
      firstBookingAt: loaded.job.firstBookingAt ?? "",
      quoteFirst: details.time === "quote",
      description: loaded.job.description,
    },
  };
}

async function findBusiness(jobId: string): Promise<"emoro" | "emporo" | ""> {
  const listed = await listNoteJobs();
  const found = listed.jobs.find((job) => job.jobId.replace(/-/g, "") === jobId.replace(/-/g, ""));
  return found?.business === "emporo" || found?.business === "emoro" ? found.business : "";
}

function visitsFromScheduled(scheduled: string): { id: string; date: string; time: string; eventId: string }[] {
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(scheduled.trim());
  if (!match) return [];
  return [{ id: "visit-1", date: match[1]!, time: match[2] ? `${match[2]}:${match[3]}` : "", eventId: "" }];
}

async function platformVisits(query: Query, jobId: string, scheduled: string) {
  try {
    await ensureVisitForColumns(query);
    const rows = await query<{ id: string; visit_date: string | null; visit_time: string | null; event_id: string | null; audience?: string | null; neighbour_email?: string | null; mention_tenant?: boolean | string | null }>(
      `SELECT id, visit_date, visit_time, event_id, audience, neighbour_email, mention_tenant FROM platform.job_visits WHERE job_id = $1 ORDER BY position`,
      [jobId],
    );
    const visits = rows.filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.visit_date ?? "")).map((row) => ({
      id: row.id,
      date: row.visit_date ?? "",
      time: row.visit_time ?? "",
      eventId: row.event_id ?? "",
      audience: cleanVisitFor(row.audience),
      neighbourEmail: row.neighbour_email ?? "",
      mentionTenant: row.mention_tenant === true || row.mention_tenant === "t" || row.mention_tenant === "true",
    }));
    return visits.length > 0 ? visits : visitsFromScheduled(scheduled);
  } catch {
    return visitsFromScheduled(scheduled);
  }
}
