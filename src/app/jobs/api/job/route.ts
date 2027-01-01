import {loadWorkflowOverlay,workflowSurfaceKey} from "@/lib/platform/workflow/surface-overlay";
import {jobsCookieValue,readJobsSession} from "@/lib/jobs-app/session";
import type {OperationalDisplay} from "@/lib/platform/workflow/display";
import { fieldDraftEnabled } from "@/lib/platform/reports/plumbing/field-draft-store";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { detachOwnedContactGroup } from "@/lib/platform/cutover/owned-contact-groups";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { contactRole, nextNeighbourProgress, type ContactRole, type NeighbourProgress } from "@/lib/jobs-app/contact-groups";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";
import { recordFirstBookingSent } from "@/lib/platform/jobs/first-booking-record";
import { createJobContact, loadJob, patchJob, updateJobContact, type JobRecord } from "@/lib/jobs-app/job-record";
import { nativeKeyEmailEnabled, nativeNeighbourEmailEnabled } from "@/lib/platform/job-mail/letters";
import { runNativeKeyPickup, runNativeNeighbourEmail } from "@/lib/platform/job-mail/send";
import { hasVerifiedOpenDeparture } from "@/lib/jobs-app/open-departure";
import { loadVisitDepartedAt } from "@/lib/jobs-app/visit-departed";
import { loadJobFamily } from "@/lib/platform/jobs/job-link";
import { loadJobStepMarks, recordStepSkip, saveStatusStepMode } from "@/lib/platform/jobs/step-marks";
import type { SkippableStep } from "@/lib/jobs-app/step-skip";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { bookingConfirmAllowed } from "@/lib/job-status/book-slot";
import { exactStatus } from "@/lib/job-status/edit";
import { mapStatus } from "@/lib/job-status/map";
import { statusShown } from "@/lib/job-status/shown-status";
import { latestHandStatus, savePlatformStatus } from "@/lib/job-status/status-store";
import { jobCopyPrefill } from "@/lib/jobs-app/job-copy";
import { backwardAsk, backwardKeepLabel, backwardRedoLabel } from "@/lib/job-action-hints";
import { catchUpSteps, statusMove, stepIsAfterStatus, type CatchStepId } from "@/lib/jobs-app/status-catch-up";
import { introBody, introSubject } from "@/lib/jobs-app/intro-email";
import { firstBookingGreetingName, firstBookingSms } from "@/lib/sms-first-booking";
import { completionHtml, completionPlain } from "@/lib/platform/completion/plan";
import { businessLabel } from "@/lib/jobs-app/types";
import { jobStepLinks } from "@/lib/jobs-app/next-step";
import { openBillingQuery, quoteAcceptance } from "@/lib/platform/billing/quote-store";
import { setContactMute, withJobMutes } from "@/lib/platform/contacts/mute-store";
import { loadIntroBounce } from "@/lib/platform/intro/bounce-store";
import { applySmsPurposeLive } from "@/lib/sms-purpose-live";
import { loadTemporarySuggestions } from "@/lib/jobs-app/temporary-suggestions";
import { appendJobStepLog, listJobStepLogs, loadKeysCollectedAt, saveKeysCollectedAt, undoJobStepLog, updateJobStepChecklist } from "@/lib/platform/jobs/step-log-store";
import { loadVisitScheduleMap, overlayDeskScheduled } from "@/lib/platform/jobs/schedule-sync-store";
import type { StepChecklistJson } from "@/lib/jobs-app/step-log";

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
  let operationalWorkflow:OperationalDisplay|undefined;
  try{
    const session=await readJobsSession(jobsCookieValue(request));
    const overlay=await loadWorkflowOverlay(session?.email??"",undefined,business);
    const key=workflowSurfaceKey(business,jobId);
    if(overlay.has(key)){
      const display=overlay.get(key);
      if(!display)return jobsJson({ok:false,message:"Workflow access is not verified."},403);
      operationalWorkflow=display;
      if(action!=="load")return jobsJson({ok:false,message:"Use the verified workflow. Legacy actions are held for this job."},409);
    }
  }catch{return jobsJson({ok:false,message:"Workflow status could not be verified."},503);}

  if (action === "copyPrefill") {
    const loaded = await loadJob(business, jobId);
    if (!loaded.ok) return jobsJson({ ok: false, message: loaded.message }, loaded.status);
    return jobsJson({ ok: true, prefill: jobCopyPrefill(loaded.job) });
  }

  if (action === "load") {
    const loaded = await loadJob(business, jobId);
    if (!loaded.ok) return jobsJson({ ok: false, message: loaded.message }, loaded.status);
    const contacts = await withJobMutes(loaded.job.jobId, loaded.job.contacts);
    const bounce = await loadIntroBounce(loaded.job.jobId);
    const phone = contacts.find((contact) => contact.role === "tenant" && contact.phone && !contact.phoneMuted)?.phone ?? "";
    const details = await loadIntroDetails(jobId);
    const visitDepartedAt = await loadVisitDepartedAt(business, loaded.job.jobId);
    const marks = await loadJobStepMarks([loaded.job.jobId]);
    const mark = marks.get(loaded.job.jobId.replace(/-/g, ""));
    const family = await loadJobFamily(loaded.job.jobId);
    const saved = await latestHandStatus(jobId).catch(() => null);
    const status = statusShown(loaded.job.status, saved);
    const introEmailStatus = bounce ? "bounced" : loaded.job.introEmailStatus;
    const visits = await loadVisitScheduleMap([loaded.job.jobId]);
    const scheduled = overlayDeskScheduled([{ jobId: loaded.job.jobId, scheduled: loaded.job.scheduled }], visits)[0]?.scheduled ?? loaded.job.scheduled;
    const stepLogs = await listJobStepLogs(loaded.job.jobId);
    const keysCollectedAt = await loadKeysCollectedAt(loaded.job.jobId);
    return jobsJson({
      ok: true,
      job: {
        ...loaded.job,
        ...(operationalWorkflow?{operationalWorkflow}:{}),
        contacts,
        status,
        scheduled,
        visitDepartedAt,
        ...mark,
        openDeparture: await hasVerifiedOpenDeparture(loaded.job.jobId,business),
        introEmailStatus,
        introBouncedAt: bounce?.bouncedAt ?? "",
        introBounceRecipient: bounce?.recipient ?? "",
        keysCollectedAt,
        stepLogs,
      },
      family,
      bookingAllowed: bookingConfirmAllowed(phone).allowed,
      quoteFirst: details.time === "quote" || family.jobType === "quote",
      reportFieldDraftEnabled: fieldDraftEnabled(),
      nativeKeyEmail: nativeKeyEmailEnabled(),
      nativeNeighbourEmail: nativeNeighbourEmailEnabled(),
    });
  }

  if (action === "muteContact") {
    const kind = body?.kind === "phone" || body?.kind === "email" ? body.kind : "";
    const value = typeof body?.value === "string" ? body.value : "";
    if (!kind || !value.trim()) return jobsJson({ ok: false, message: "Choose a phone or email." }, 400);
    const saved = await setContactMute({ jobId, kind, value, muted: body?.muted !== false });
    if (!saved.ok) return jobsJson({ ok: false, message: saved.message }, 502);
    return jobsJson({ ok: true, sends: false });
  }

  if (action === "skipStep") {
    const step = body?.step === "intro" || body?.step === "sms" || body?.step === "book" || body?.step === "quote" ? body.step as SkippableStep : "";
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

  if (action === "temporarySuggestions") {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    const suggestions = opened ? await loadTemporarySuggestions(opened.query, jobId) : [];
    return jobsJson({ ok: true, suggestions });
  }

  if (action === "add") {
    const created = await createJobContact(business, jobId, {
      name: typeof body?.name === "string" ? body.name : "",
      phone: typeof body?.phone === "string" ? body.phone : "",
      email: typeof body?.email === "string" ? body.email : "",
      note: typeof body?.note === "string" ? body.note : "",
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
      note: typeof body?.note === "string" ? body.note : "",
      role: roleOf(body?.role),
    }, typeof body?.address === "string" ? body.address : "");
    if (!updated.ok) return jobsJson({ ok: false, message: updated.message }, 400);
    return jobsJson({ ok: true, sync: updated.sync });
  }

  if (action === "remove") {
    const pageId = typeof body?.pageId === "string" ? body.pageId : "";
    if (!(await archiveContact(pageId, jobId, business))) return jobsJson({ ok: false, message: "That contact could not be removed." }, 502);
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

  if (action === "statusCatchUp" || action === "statusApply") {
    const next = exactStatus(business, typeof body?.status === "string" ? body.status : "");
    if (!next) return jobsJson({ ok: false, message: "That status is not a Notion option for this company." }, 400);
    const loaded = await loadJob(business, jobId);
    if (!loaded.ok) return jobsJson({ ok: false, message: loaded.message }, loaded.status);
    const planned = await planCatchUp(loaded.job, next, body?.quoteState);
    const backward = statusMove(loaded.job.status, next) === "back";
    if (action === "statusCatchUp") {
      if (backward) return jobsJson({ ok: true, direct: false, backward: true, prompt: backwardAsk, redoLabel: backwardRedoLabel, keepLabel: backwardKeepLabel, steps: [] });
      return jobsJson({ ok: true, direct: planned.steps.length === 0, steps: planned.steps });
    }
    if (backward) {
      const choice = body?.backward === "redo" || body?.backward === "keep" ? body.backward : "";
      if (!choice) return jobsJson({ ok: false, message: backwardAsk, sends: false }, 400);
      const ok = await patchJob(jobId, { Status: { select: { name: next } } });
      if (!ok) return jobsJson({ ok: false, message: "The status could not be saved." }, 502);
      await rememberStatus(business, jobId, loaded.job.status, next);
      await saveStatusStepMode(jobId, choice === "redo" ? "redo" : "kept");
      const messages = choice === "redo" ? redoMessages(loaded.job, next) : [];
      return jobsJson({ ok: true, status: next, main: mapStatus(next)?.main ?? "", href: "", sends: false, messages });
    }
    await saveStatusStepMode(jobId, "");
    for (const step of planned.steps) {
      const choice = choiceFor(body?.choices, step.id);
      if (choice === "do") continue;
      const saved = await recordStepSkip({ business, jobId, step: step.id });
      if (!saved.ok) return jobsJson({ ok: false, message: saved.message, sends: false }, 502);
    }
    const ok = await patchJob(jobId, { Status: { select: { name: next } } });
    if (!ok) return jobsJson({ ok: false, message: "The status could not be saved." }, 502);
    await rememberStatus(business, jobId, loaded.job.status, next);
    const first = planned.steps.find((step) => choiceFor(body?.choices, step.id) === "do");
    return jobsJson({ ok: true, status: next, main: mapStatus(next)?.main ?? "", href: first?.href ?? "", sends: false });
  }

  if (action === "statusRedoSend") {
    if (body?.confirm !== true) return jobsJson({ ok: false, message: "Confirm before sending. Nothing was sent.", sends: false }, 400);
    const step = body?.step === "intro" || body?.step === "sms" || body?.step === "completion" ? body.step : "";
    const text = typeof body?.body === "string" ? body.body.trim() : "";
    if (!step || !text) return jobsJson({ ok: false, message: "Enter the message. Nothing was sent.", sends: false }, 400);
    const loaded = await loadJob(business, jobId);
    if (!loaded.ok) return jobsJson({ ok: false, message: loaded.message, sends: false }, loaded.status);
    const contacts = await withJobMutes(loaded.job.jobId, loaded.job.contacts);
    const tenants = contacts.filter((contact) => contact.role === "tenant");
    if (step === "sms") {
      const phones = tenants.filter((contact) => contact.phone && !contact.phoneMuted).map((contact) => contact.phone);
      const { smsHref } = await import("@/lib/jobs-app/sms");
      const link = smsHref(phones, text);
      if (!link) return jobsJson({ ok: false, message: "No tenant mobile is ready. Nothing was sent.", sends: false }, 400);
      return jobsJson({ ok: true, sends: false, manual: true, href: link.href, message: "Messages opens with this text. It is sent only if you send it there." });
    }
    if (step === "completion") {
      const { sendCompletionMessage } = await import("@/lib/platform/leave/completion-send");
      const sent = await sendCompletionMessage({ business, jobId, includeVoucher: false, includeReview: false, confirm: true, text, resend: true });
      return jobsJson({ ...sent, sends: sent.ok }, sent.ok ? 200 : 400);
    }
    const phones = loaded.job.contacts.map((contact) => contact.phone);
    const subject = typeof body?.subject === "string" ? body.subject : "";
    const { nativeIntroAllowed, nativeIntroEnabled } = await import("@/lib/platform/intro/plan");
    const { sendNativeIntro } = await import("@/lib/platform/intro/send");
    if (nativeIntroEnabled() && nativeIntroAllowed(phones)) {
      const sent = await sendNativeIntro({
        phones,
        action: "send",
        business,
        jobId,
        address: loaded.job.address,
        pmAgency: loaded.job.customer,
        desc: loaded.job.description,
        subject,
        body: text,
        tenants: tenants.map((contact) => ({ name: contact.name, email: contact.emailMuted ? "" : contact.email })),
        resend: true,
      });
      return jobsJson({ ...sent.body, sends: sent.body.ok && sent.body.status === "sent" }, sent.status);
    }
    const { sendIntroEmail } = await import("@/lib/jobs-app/webhooks");
    const sent = await sendIntroEmail({
      jobId,
      business,
      desc: loaded.job.description,
      address: loaded.job.address,
      pmAgency: loaded.job.customer,
      tenants: tenants.map((contact) => ({ name: contact.name, email: contact.emailMuted ? "" : contact.email })),
      action: "send",
      subject,
      body: text,
    });
    return jobsJson({ ...sent.body, sends: sent.body.ok }, sent.status);
  }

  if (action === "listStepLog") {
    return jobsJson({ ok: true, logs: await listJobStepLogs(jobId), sends: false });
  }

  if (action === "appendStepLog") {
    const stepKey = typeof body?.stepKey === "string" ? body.stepKey.trim() : "";
    if (!stepKey) return jobsJson({ ok: false, message: "Choose a step." }, 400);
    const log = await appendJobStepLog({
      jobId,
      business,
      stepKey,
      outcome: typeof body?.outcome === "string" ? body.outcome : "done",
      contactId: typeof body?.contactId === "string" ? body.contactId : "",
      contactLabel: typeof body?.contactLabel === "string" ? body.contactLabel : "",
      appointmentAt: typeof body?.appointmentAt === "string" ? body.appointmentAt : "",
      source: typeof body?.source === "string" ? body.source : "manual",
      note: typeof body?.note === "string" ? body.note : "",
      checklist: body?.checklist && typeof body.checklist === "object" ? body.checklist as StepChecklistJson : {},
    });
    if (!log) return jobsJson({ ok: false, message: "The step was not recorded." }, 502);
    return jobsJson({ ok: true, log, sends: false });
  }

  if (action === "updateStepChecklist") {
    const logId = typeof body?.logId === "string" ? body.logId : "";
    const checklist = body?.checklist && typeof body.checklist === "object" ? body.checklist as StepChecklistJson : null;
    if (!logId || !checklist) return jobsJson({ ok: false, message: "Choose a checklist." }, 400);
    const saved = await updateJobStepChecklist({ id: logId, jobId, business, checklist });
    if (!saved) return jobsJson({ ok: false, message: "The checklist was not saved." }, 502);
    return jobsJson({ ok: true, sends: false });
  }

  if (action === "undoStepLog") {
    const logId = typeof body?.logId === "string" ? body.logId : "";
    if (!logId) return jobsJson({ ok: false, message: "Choose a step." }, 400);
    const saved = await undoJobStepLog({ id: logId, jobId, business });
    if (!saved) return jobsJson({ ok: false, message: "The step was not undone." }, 502);
    return jobsJson({ ok: true, sends: false });
  }

  if (action === "keysCollected") {
    const collected = body?.collected === true;
    const at = await saveKeysCollectedAt(jobId, collected);
    if (collected) {
      await appendJobStepLog({ jobId, business, stepKey: "keys_collected", outcome: "done", source: "vacant" });
    }
    return jobsJson({ ok: true, keysCollectedAt: at, sends: false });
  }

  if (action === "smsPurpose") {
    const purpose = typeof body?.purpose === "string" ? body.purpose : "";
    const saved = await applySmsPurposeLive({ business, jobId, purpose });
    return jobsJson({
      ok: saved.ok,
      message: saved.message,
      status: saved.jobStatus,
      purpose: saved.purpose,
      statusStepMode: saved.statusStepMode ?? "",
      statusOnly: true,
      sends: false,
    }, saved.ok ? 200 : saved.status);
  }

  if (action === "status") {
    const next = typeof body?.status === "string" ? body.status.trim() : "";
    if (!next) return jobsJson({ ok: false, message: "There is no next status." }, 400);
    const before = await loadJob(business, jobId);
    const ok = await patchJob(jobId, { Status: { select: { name: next } } });
    if (!ok) return jobsJson({ ok: false, message: "The status could not be saved." }, 502);
    if (before.ok) await rememberStatus(business, jobId, before.job.status, next);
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

function choiceFor(value: unknown, id: CatchStepId): "skip" | "do" {
  if (!Array.isArray(value)) return "skip";
  const found = value.find((item) => item && typeof item === "object" && (item as { id?: unknown }).id === id) as { choice?: unknown } | undefined;
  return found?.choice === "do" ? "do" : "skip";
}

async function planCatchUp(job: JobRecord, to: string, quoteState: unknown): Promise<{ steps: { id: CatchStepId; label: string; href: string }[] }> {
  const details = await loadIntroDetails(job.jobId);
  const family = await loadJobFamily(job.jobId);
  const marks = await loadJobStepMarks([job.jobId]);
  const mark = marks.get(job.jobId.replace(/-/g, ""));
  const introStatus = (job.introEmailStatus ?? "").trim().toLowerCase().replace(/\s+/g, "");
  const introSent = introStatus === "sent" || introStatus === "queued" || introStatus === "alreadysent" || Boolean((job.emailThreadId ?? "").trim() || (job.emailMsgId ?? "").trim());
  const opened = await openBillingQuery().catch(() => null);
  const quotes = opened ? await quoteAcceptance(opened.query, job.jobId).catch(() => null) : null;
  const quoteName = typeof quoteState === "string" ? quoteState : "";
  const phone = job.contacts.find((contact) => contact.role === "tenant" && contact.phone)?.phone ?? "";
  const links = jobStepLinks({ jobId: job.jobId, business: job.business, smsHref: `/jobs/job/${job.jobId}/sms?business=${job.business}`, bookingAllowed: bookingConfirmAllowed(phone).allowed, native: job.native === true, notionPageId: job.notionPageId });
  const href: Record<CatchStepId, string> = { intro: links.intro, sms: links.sms, book: links.book || links.notion, quote: links.quote };
  const steps = catchUpSteps({
    from: job.status,
    to,
    quoteFirst: details.time === "quote" || family.jobType === "quote",
    vacant: job.vacant || family.access === "vacant",
    hasTenantPhone: job.contacts.some((contact) => contact.role === "tenant" && contact.phone.trim()),
    introRecorded: introSent || (!introSent && (Boolean(mark?.introSkippedAt) || introStatus === "skipped")),
    smsRecorded: Boolean(mark?.smsSkippedAt || (job.firstBookingAt ?? "").trim()),
    bookRecorded: Boolean(job.scheduled.trim() || mark?.bookSkippedAt),
    quoteRecorded: (quotes?.quoteCount ?? 0) > 0 || quoteName === "draft" || quoteName === "sent" || quoteName === "accepted" || quoteName === "variation",
  });
  return { steps: steps.map((step) => ({ ...step, href: href[step.id] })) };
}

function redoMessages(job: JobRecord, to: string): { id: string; label: string; channel: "email" | "sms"; subject: string; body: string }[] {
  const tenants = job.contacts.filter((contact) => contact.role === "tenant");
  const rows: { id: string; label: string; channel: "email" | "sms"; subject: string; body: string }[] = [];
  if (stepIsAfterStatus("intro", to) && !job.vacant) {
    rows.push({
      id: "intro",
      label: "Intro email",
      channel: "email",
      subject: introSubject(job.address || job.title, businessLabel(job.business)),
      body: introBody({ business: job.business, brand: businessLabel(job.business), address: job.address || job.title, pmAgency: job.customer, desc: job.description, tenants: tenants.map((contact) => ({ name: contact.name, email: contact.email })) }, tenants[0]?.name ?? ""),
    });
  }
  if (stepIsAfterStatus("sms", to) && !job.vacant) {
    rows.push({
      id: "sms",
      label: "First booking text",
      channel: "sms",
      subject: "",
      body: firstBookingSms({ greetingName: firstBookingGreetingName(tenants), brand: businessLabel(job.business), address: job.address || job.title, description: job.description, agency: job.customer }),
    });
  }
  if (stepIsAfterStatus("completion", to)) {
    const html = completionHtml({ business: job.business, address: job.address || job.title, names: tenants.map((contact) => contact.name), vacant: job.vacant });
    rows.push({ id: "completion", label: "Completion email", channel: "email", subject: "", body: completionPlain(html) });
  }
  return rows;
}

/** Best effort. A real job has no test-copy row, and the Notion status is already saved. */
async function rememberStatus(business: Business, jobId: string, from: string, to: string): Promise<void> {
  const mapped = mapStatus(to);
  if (!mapped) return;
  await savePlatformStatus({
    ok: true,
    jobId,
    pageId: jobId,
    business,
    from,
    label: to,
    main: mapped.main,
    sub: mapped.sub,
    phone: "",
  }, "jobs").catch(() => undefined);
}

async function archiveContact(pageId: string, jobId = "", business?: Business): Promise<boolean> {
  if (!pageId) return false;
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (jobId && await neonOwnsJobId(jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return false;
    if (neonOnlyOn()) {
      if (!business) return false;
      try { await detachOwnedContactGroup(opened.query,business,jobId,pageId); return true; }
      catch { return false; }
    }
    await opened.query(`DELETE FROM platform.job_tenants WHERE id = $1 OR replace(id, '-', '') = replace($1, '-', '')`, [pageId]);
    await opened.query(`DELETE FROM platform.job_contacts WHERE contact_id = $1 OR replace(contact_id, '-', '') = replace($1, '-', '')`, [pageId]).catch(() => undefined);
    await enqueueNotionBackup({ kind: "contact", notionId: pageId, payload: { archive: true }, query: opened.query });
    return true;
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return false;
  const response = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": "2025-09-03" },
    body: JSON.stringify({ archived: true }),
  });
  return response.ok;
}
